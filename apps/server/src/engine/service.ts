import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type AgentArtifact,
  type AgentIdentity,
  type AgentMemory,
  type AgentNotification,
  type AgentTask,
  type AgentWorkspace,
  createTaskSchema,
  type Evidence,
  type Goal,
  goalInputSchema,
  type Idea,
  type MemorySuggestion,
  type Monitor,
  memorySuggestionSchema,
  monitorInputSchema,
  type Routine,
  type RunEvent,
  routineInputSchema,
  timeZoneSchema,
} from "../../../../packages/domain/src/agent.ts";
import type {
  ActionProposal,
  Artifact,
  BrowserSession,
  Mail,
  ProposalInput,
} from "../../../../packages/domain/src/index.ts";
import { modelLabel, USAGE_KINDS } from "../../../../packages/domain/src/model-names.ts";
import { type ActionService, usesGoogle } from "../actions.ts";
import type { AgentInboxItem } from "../agent-email-tools.ts";
import type { Alarms } from "../alarms.ts";
import type { AppEvents } from "../app-events.ts";
import type { ApprovalRules } from "../approval-rules.ts";
import type { AppConnector } from "../apps.ts";
import { type Areas, searchPlace } from "../area.ts";
import type { Backups } from "../backups.ts";
import type { BrowserService } from "../browser.ts";
import type { TodayCalendar } from "../calendar-today.ts";
import { ChatSummaries, summarySystemPrompt } from "../chat-summary.ts";
import type { CodeSandbox } from "../code-sandbox.ts";
import {
  type Commitments,
  commitmentFromEmailPrompt,
  commitmentsFromWordsPrompt,
  emailCommitmentKey,
  looksLikeConfirmation,
  mentionsPlan,
  parseCommitment,
  parseCommitments,
} from "../commitments.ts";
import { ComputerService } from "../computer.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import type { Devices } from "../devices.ts";
import type { Directions } from "../directions.ts";
import { type EmailViews, emailsIn } from "../email-views.ts";
import { AppError } from "../errors.ts";
import { FileShares } from "../file-shares.ts";
import type { LookAtImage } from "../file-tools.ts";
import type { Files } from "../files.ts";
import type { Gadgets } from "../gadgets/gadgets.ts";
import type { HeadsUps } from "../heads-ups.ts";
import type { HealthService } from "../health.ts";
import { ideasSystemPrompt, parseIdeas } from "../ideas-ai.ts";
import { jobEmail } from "../job-email.ts";
import { backgroundFailure } from "../log.ts";
import type { MailAlerts } from "../mail-alerts.ts";
import type { MealCheckIns } from "../meal-checkins.ts";
import type { Meetings } from "../meetings.ts";
import { MiniApps } from "../mini-apps.ts";
import type { ModelChoices, ModelJob } from "../model-choices.ts";
import type { Nearby } from "../nearby.ts";
import { People } from "../people.ts";
import { Persona } from "../persona.ts";
import type { Pictures } from "../pictures.ts";
import type { PlaceReminders } from "../place-reminders.ts";
import type { Plans } from "../plans.ts";
import type { Forgetting } from "../privacy.ts";
import { chiefSystemPrompt, type Proactive } from "../proactive.ts";
import type { WeeklyRecap } from "../recap.ts";
import type { ReceiptBox } from "../receipt-box.ts";
import type { ReceiptNudges } from "../receipt-nudges.ts";
import { Receipts } from "../receipts.ts";
import type { RecipeKitchen } from "../recipe-writer.ts";
import { hideText } from "../redaction.ts";
import type { RehearsalRecord } from "../rehearsal.ts";
import type { ReminderService } from "../reminders.ts";
import type { Geocoder } from "../rich-cards.ts";
import type { Logins } from "../sign-in.ts";
import type { ScheduledPosts } from "../space-posts.ts";
import type { Travel } from "../travel.ts";
import type { UrgentAlerts } from "../urgent-alerts.ts";
import type { UsageMeter, UsageTotals } from "../usage.ts";
import type { CallEar } from "../voice-approval.ts";
import {
  JUDGMENTS_PER_DAY,
  judgmentDay,
  PAGE_CHARS,
  parseVerdict,
  steadyText,
  watchJudgePrompt,
} from "../watch-judge.ts";
import type { WeatherService } from "../weather.ts";
import type { WebSearch } from "../web-search.ts";
import type { WebsiteBuilds } from "../website/builds.ts";
import type { Whereabouts } from "../whereabouts.ts";
import type { WorkspaceService } from "../workspace.ts";
import type { WristNotices } from "../wrist-notices.ts";
import { localNow } from "./clock.ts";
import { analyzeSpending } from "./finance.ts";
import { rememberStep } from "./job-steps.ts";
import { executeModelTask } from "./model.ts";
import { nextRun, routinePrompt } from "./routines.ts";
import { type CallPlan, complete } from "./tanstack-agent.ts";
import { LostLeaseError, type TaskContext, TaskWorker } from "./worker.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const date = () => new Date().toISOString();
const terminal = new Set(["succeeded", "failed", "cancelled"]);
/** Jobs whose name matches what someone said: the whole phrase, or else all its words. */
export function matchJobs<T extends { title: string }>(tasks: T[], said: string) {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const phrase = plain(said);
  const whole = tasks.filter((task) => plain(task.title).includes(phrase));
  if (whole.length) return whole;
  const words = phrase.split(" ").filter((word) => word.length > 2);
  return words.length
    ? tasks.filter((task) => words.every((word) => plain(task.title).includes(word)))
    : [];
}
/** The last tidy of Activity, for Undo. */
interface TidyBatch {
  id: "last-tidy";
  jobs: string[];
  receipts: string[];
  /** Jobs that were stopped to archive them; Undo brings them back, still stopped. */
  stopped: string[];
  /** Routines turned off with them; Undo turns them back on. */
  routinesOff?: string[];
  at: string;
}
/** How recent something is for the weekly tidy: bringing it back counts as new. */
const age = (since: string, restoredAt?: string | null) =>
  Math.max(Date.parse(since), restoredAt ? Date.parse(restoredAt) : 0);
/** The routine a job is a run of ("Outlook check-in · Oct 9" comes from "Outlook check-in"). */
export function routineOf(task: AgentTask, routines: Routine[]) {
  return routines.find(
    (routine) =>
      task.input.routineId === routine.id || task.title.startsWith(`${routine.title} · `),
  );
}
/** Finished jobs and decided receipts leave Activity on their own after this long. */
export const TIDY_AFTER = 7 * 24 * 60 * 60_000;
/** A review that's been decided (or ran out): nothing left for the person to do on it. */
const receiptDone = (action: ActionProposal) =>
  ["succeeded", "failed", "denied", "cancelled", "expired"].includes(action.status) ||
  (action.status === "awaiting_review" && Date.parse(action.expiresAt) < Date.now());
/** How long the bell keeps an update, unless it still needs the person. */
export const UPDATE_DAYS = 7;
/**
 * The bell's updates: the last week's, plus older ones still waiting on the person (a job with
 * a question or an approval). Older updates are kept, not deleted: jobs re-post their outcome
 * every minute, and a deleted update would come back as new.
 */
export function recentUpdates(
  notifications: AgentNotification[],
  tasks: Pick<AgentTask, "id" | "status">[],
  now = Date.now(),
) {
  const since = now - UPDATE_DAYS * 86_400_000;
  const waiting = new Set(
    tasks
      .filter((task) => task.status === "waiting_input" || task.status === "waiting_approval")
      .map((task) => task.id),
  );
  return notifications.filter(
    (item) => Date.parse(item.createdAt) >= since || (!!item.taskId && waiting.has(item.taskId)),
  );
}

export class AgentService {
  readonly worker: TaskWorker;
  /** Summaries of the older part of long chats, written by the background model. */
  readonly chats: ChatSummaries;
  /** Links to files that anyone with the link can open until they expire. */
  readonly shares: FileShares;
  /** What was hidden from the model for each answer (the "What I used" button). */
  readonly receipts: Receipts;
  /** Small pages and dashboards Neddy builds, shareable by link. */
  readonly miniApps: MiniApps;
  /** Pages on the people and groups the person deals with. */
  readonly people: People;
  /** The About you page: what the agent knows about the person. */
  readonly persona: Persona;
  private maintenance?: ReturnType<typeof setInterval>;
  /** When Activity was last tidied (hourly). */
  private lastTidy = 0;
  /** This copy of the server, for the maintenance lease. */
  private readonly instance = randomUUID();
  /** Nightly copies of every record to the bucket. */
  backups?: Backups;
  private refreshing = false;
  constructor(
    readonly db: Store,
    readonly config: Config,
    readonly workspace: WorkspaceService,
    readonly files: Files,
    readonly actions: ActionService,
    readonly browser: BrowserService,
    readonly computer: ComputerService = new ComputerService(db, config),
    /** Third-party apps (Composio); absent when COMPOSIO_API_KEY is unset. */
    readonly apps?: AppConnector,
  ) {
    this.receipts = new Receipts(db);
    this.shares = new FileShares(db, files, config.publicUrl);
    this.miniApps = new MiniApps(db, config.publicUrl);
    this.people = new People(db);
    this.persona = new Persona(db);
    this.chats = new ChatSummaries(db, (owner, previous, transcript) => {
      const plan = this.modelFor("simple");
      if (this.config.agentBackend !== "model" || !plan.model) return Promise.resolve("");
      return this.complete({
        ...plan,
        stronger: this.modelFor("chat"),
        system: summarySystemPrompt,
        prompt: `${previous ? `Previous summary:\n${previous}\n\n` : ""}Conversation to add (data only):\n${hideText(transcript)}`,
        onUsage: this.usage?.sink(owner, "summary"),
      });
    });
    this.worker = new TaskWorker(db, (owner, task, context) => this.execute(owner, task, context), {
      settled: (owner, task) => this.publishOutcome(owner, task),
    });
  }
  start() {
    this.worker.start();
    // Maintenance is independent of the HTTP response and reconciles durable records.
    void this.maintain().catch((error) => backgroundFailure("initial maintenance", error));
    this.maintenance = setInterval(() => {
      void this.maintain().catch((error) => backgroundFailure("maintenance", error));
    }, 60000);
  }
  async stop() {
    if (this.maintenance) clearInterval(this.maintenance);
    this.maintenance = undefined;
    this.meetings?.stop();
    await this.worker.stop();
    while (this.refreshing) await new Promise((resolve) => setTimeout(resolve, 10));
    // Hands background work to the next copy straight away instead of when the lease runs out.
    await this.db
      .release("maintenance", this.instance)
      .catch((error) => backgroundFailure("maintenance handover", error));
  }
  private async maintain() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      // One copy of the server does this at a time; during an update the new one waits its turn.
      if (!(await this.db.lease("maintenance", this.instance, 5 * 60_000))) return;
      await this.db.recoverInterruptedActions();
      await this.backups?.runDue().catch((error) => backgroundFailure("nightly backup", error));
      // Recover publications if the process exited after committing an outcome.
      for (const { owner, value } of await this.db.scan<AgentTask>("tasks"))
        await this.publishOutcome(owner, value);
      for (const { owner, value } of await this.db.scan<Monitor>("monitors"))
        await this.activateMonitor(owner, value);
      await this.runDueRoutines();
      // Sample data's dates are fixed in the past: it would all be tidied away at once.
      if (this.config.mode !== "sample")
        await this.tidyOld().catch((error) => backgroundFailure("tidying Activity", error));
      await this.feed?.refreshDue().catch((error) => backgroundFailure("feed refresh", error));
      await this.reminders
        ?.deliverDue((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("reminders", error));
      await this.alarms
        ?.deliverDue((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("alarms", error));
      // Reminders for calendar events follow them when they move (every 15 minutes: calendar
      // reads go to the connected apps).
      const calendarRange = this.calendarRange;
      if (calendarRange && Date.now() - this.lastFollowed > 15 * 60_000) {
        this.lastFollowed = Date.now();
        await this.reminders
          ?.followEvents(async (owner, from, to) => (await calendarRange(owner, from, to)).events)
          .catch((error) => backgroundFailure("reminders following events", error));
      }
      await this.meetings
        ?.maintain()
        .catch((error) => backgroundFailure("recorded meetings", error));
      await this.spacePosts
        ?.publishDue((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("scheduled posts", error));
      await this.commitments
        ?.nudgeDue((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("commitments", error));
      await this.runDailyChecks().catch((error) => backgroundFailure("daily check", error));
      await this.weeklyRecap?.due().catch((error) => backgroundFailure("weekly recap", error));
      await this.receiptNudges
        ?.tick()
        .catch((error) => backgroundFailure("receipt questions", error));
      await this.receiptNudges
        ?.sweepEmail((data) => emailsIn(data, "gmail"))
        .catch((error) => backgroundFailure("receipt emails", error));
      await this.checkIns
        ?.due((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("meal check-ins", error));
      await this.headsUps
        ?.due((owner) => this.removed(owner))
        .catch((error) => backgroundFailure("heads-ups", error));
      for (const { owner, value } of await this.db.scan<Idea>("ideas"))
        if (
          value.status === "accepted" &&
          value.taskId &&
          !(await this.db.get(owner, "tasks", value.taskId))
        )
          await this.decideIdea(owner, value.id, "accept").catch(async (error) => {
            backgroundFailure("recover accepted idea", error);
            await this.notify(
              owner,
              "Accepted idea needs attention",
              "Open the idea again after making room for another task.",
              undefined,
              `idea-recovery:${value.id}`,
            );
          });
      for (const { owner, value } of await this.db.scan<{ id: string; lastIdeasAt?: string }>(
        "agent-settings",
      )) {
        if (value.id !== "identity" || (await this.removed(owner))) continue;
        if (!value.lastIdeasAt || Date.now() - Date.parse(value.lastIdeasAt) > 15 * 60000)
          await this.refreshIdeas(owner).catch(async () => {
            await this.notify(
              owner,
              "Source refresh needs attention",
              "Reconnect the source or refresh Ideas to see the error.",
              undefined,
              `source-error:${Math.floor(Date.now() / 3600000)}`,
            );
          });
      }
    } finally {
      this.refreshing = false;
    }
  }
  /** A person the admin removed keeps their data, but their agent stops working in the background. */
  private async removed(owner: string) {
    return (
      (await this.db.get<{ status: string }>("system", "accounts", owner))?.status === "disabled"
    );
  }
  async ensure(owner: string) {
    await this.db.insertIfAbsent(owner, "agent-settings", {
      id: "identity",
      name: "Neddy",
      tone: "warm",
      character: "neddy",
    });
  }
  async snapshot(owner: string): Promise<AgentWorkspace> {
    await this.ensure(owner);
    const [
      tasks,
      goals,
      monitors,
      ideas,
      memories,
      artifacts,
      notifications,
      identity,
      suggestions,
      routines,
    ] = await Promise.all([
      this.db.list<AgentTask>(owner, "tasks"),
      this.db.list<Goal>(owner, "goals"),
      this.db.list<Monitor>(owner, "monitors"),
      this.db.list<Idea>(owner, "ideas"),
      this.db.list<AgentMemory>(owner, "memories"),
      this.db.list<AgentArtifact>(owner, "agent-artifacts"),
      this.db.list<AgentNotification>(owner, "notifications"),
      this.db.get<AgentIdentity>(owner, "agent-settings", "identity"),
      this.db.list<MemorySuggestion>(owner, "memory-suggestions"),
      this.db.list<Routine>(owner, "routines"),
    ]);
    const heartbeat = await this.db.get<{ lastTickAt: string }>("system", "worker-status", "tasks");
    return {
      tasks,
      goals,
      monitors,
      ideas,
      memories,
      memorySuggestions: suggestions.filter((s) => s.status === "pending"),
      routines: routines.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      artifacts,
      notifications: recentUpdates(notifications, tasks),
      identity: identity ?? { name: "Neddy", tone: "warm", character: "neddy" },
      worker: {
        running:
          this.worker.running ||
          Boolean(heartbeat && Date.now() - Date.parse(heartbeat.lastTickAt) < 15000),
        lastTickAt: heartbeat?.lastTickAt ?? this.worker.lastTickAt,
      },
    };
  }
  async getTask(owner: string, id: string) {
    const task = await this.db.get<AgentTask>(owner, "tasks", id);
    if (!task) throw new AppError("Task not found", 404);
    return task;
  }
  async detail(owner: string, id: string) {
    const task = await this.getTask(owner, id);
    const files = (await this.db.list<Artifact>(owner, "files")).filter((file) =>
      task.artifactIds.includes(file.id),
    );
    const browsers = (await this.db.list<BrowserSession>(owner, "browsers")).filter((browser) =>
      [task.state.browserId, task.state.sessionId].includes(browser.id),
    );
    return {
      task,
      files: files.map((file) => this.files.signed(owner, file)),
      browsers: browsers.map((browser) => this.browser.decorate(owner, browser)),
      events: (await this.db.list<RunEvent>(owner, "run-events"))
        .filter((e) => e.taskId === id)
        .sort((a, b) => a.date.localeCompare(b.date)),
      artifacts: (await this.db.list<AgentArtifact>(owner, "agent-artifacts")).filter(
        (a) => a.taskId === id,
      ),
      /** Apps it may run steps in without asking, from "the rest of this job" on an approval. */
      allowedApps: await this.actions.jobAllowances(owner, id),
    };
  }
  /** The job asks again before each step in other apps. */
  async askEachTime(owner: string, id: string) {
    await this.getTask(owner, id);
    await this.actions.stopJobAllowances(owner, id);
    return { allowedApps: [] as string[] };
  }
  async createTask(owner: string, raw: unknown, idempotencyKey?: string, held = false) {
    const input = createTaskSchema.parse(raw);
    // Document tasks fill a PDF form attached to an email; they can't run without that email.
    if (input.kind === "document" && typeof input.input.messageId !== "string")
      throw new AppError(
        "Document tasks fill a PDF form attached to an email; choose the email first. To read or summarize a file, use read_file.",
        422,
      );
    if (input.kind === "monitor" && !held)
      throw new AppError(
        "To watch a web page, create a watch; for recurring checks of email or apps, create a routine",
        422,
      );
    if (input.goalId && !(await this.db.get(owner, "goals", input.goalId)))
      throw new AppError("Goal not found", 404);
    const id = idempotencyKey ? hash(`task:${idempotencyKey}`) : randomUUID();
    const existing = await this.db.get<AgentTask>(owner, "tasks", id);
    if (existing) return existing;
    if (
      (await this.db.list<AgentTask>(owner, "tasks")).filter((t) => !terminal.has(t.status))
        .length >= 100
    )
      throw new AppError("Finish or cancel some tasks before adding more", 409);
    const titles =
      input.kind === "document"
        ? [
            "Find the source document",
            "Fill a new copy",
            "Prepare a reply",
            "Wait for your decision",
            "Record the outcome",
          ]
        : input.kind === "monitor"
          ? ["Check the source", "Compare with the last observation", "Report a meaningful change"]
          : input.kind === "finance"
            ? ["Validate transactions", "Calculate the summary", "Save your tracker"]
            : ["Understand the outcome", "Plan the work", "Use connected tools", "Return a result"];
    const task: AgentTask = {
      id,
      title: input.title ?? input.prompt.slice(0, 90),
      prompt: input.prompt,
      kind: input.kind,
      goalId: input.goalId,
      status: held ? "paused" : "queued",
      plan: titles.map((title, i) => ({ id: String(i), title, status: "pending" })),
      evidence: [],
      input: input.input,
      state: {
        connectionId: (await this.workspace.connection(owner))?.id ?? null,
        ...(held && input.kind === "monitor" ? { initializingMonitor: true } : {}),
      },
      createdAt: date(),
      updatedAt: date(),
      attempts: 0,
      leaseId: null,
      leaseUntil: null,
      artifactIds: [],
    };
    // A job the person hands off counts toward their plan; routines and watches don't yet.
    if (input.input.handedOff === true && this.plans) {
      const claim = await this.plans.claimJob(owner, id);
      if (!claim.ok) throw new AppError(claim.text, 429);
    }
    await this.ensure(owner);
    await this.db.insertIfAbsent(owner, "tasks", task);
    return (await this.db.get<AgentTask>(owner, "tasks", id)) ?? task;
  }
  /** Marks every unread update about a task as read; returns how many there were. */
  /** "Mark all read": every update in the bell, said or tapped. Returns how many were unread. */
  async readAllNotifications(owner: string) {
    const unread = (await this.db.list<AgentNotification>(owner, "notifications")).filter(
      (item) => !item.read,
    );
    for (const item of unread)
      await this.db.compareAndSwap(owner, "notifications", item.id, {}, { read: true });
    return unread.length;
  }
  async readTaskNotifications(owner: string, taskId: string) {
    const unread = (await this.db.list<AgentNotification>(owner, "notifications")).filter(
      (item) => item.taskId === taskId && !item.read,
    );
    for (const item of unread)
      await this.db.compareAndSwap(owner, "notifications", item.id, {}, { read: true });
    return unread.length;
  }
  async control(owner: string, id: string, action: "pause" | "resume" | "cancel" | "retry") {
    const task = await this.getTask(owner, id);
    // Stopping or retrying a task answers the updates about it.
    if (action === "cancel" || action === "retry") await this.readTaskNotifications(owner, id);
    if (action === "cancel" && task.status === "succeeded")
      throw new AppError("This job is already done.", 409);
    if (action === "retry" && task.status !== "failed")
      throw new AppError("Only a job that couldn’t finish can be tried again.", 409);
    if (action === "resume" && task.status !== "paused")
      throw new AppError("This job isn’t paused.", 409);
    if (action === "pause" && (terminal.has(task.status) || task.status === "paused")) return task;
    const status =
      action === "cancel"
        ? "cancelled"
        : action === "pause"
          ? "paused"
          : task.actionId
            ? "waiting_approval"
            : "queued";
    if (action === "retry" && task.actionId) {
      const a = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (a && a.status !== "succeeded")
        throw new AppError(
          "Check the reviewed action before retrying; its outcome may be uncertain. Start a new job when that’s sorted out.",
          409,
        );
    }
    const updated = await this.db.compareAndSwap<AgentTask>(
      owner,
      "tasks",
      id,
      // A job never picked up by the worker has no lease field at all.
      { status: task.status, ...(task.leaseId === undefined ? {} : { leaseId: task.leaseId }) },
      {
        status,
        leaseId: null,
        leaseUntil: null,
        error: null,
        updatedAt: date(),
        result:
          action === "cancel"
            ? "Stopped by you."
            : action === "pause"
              ? "Paused. Resume when you’re ready."
              : "",
        ...(task.kind === "monitor" && action === "resume"
          ? { state: { ...task.state, failures: 0, notice: null, resumingMonitor: false } }
          : {}),
      },
    );
    if (!updated) throw new AppError("This job just changed. Try again.", 409);
    this.worker.abort(id);
    if (task.kind === "monitor")
      await this.db.compareAndSwap(
        owner,
        "monitors",
        String(task.input.monitorId),
        {},
        {
          status: action === "cancel" ? "stopped" : action === "pause" ? "paused" : "active",
          nextCheckAt: date(),
          // Clearing the error fences out a failure reconcile that read the task before this.
          ...(action === "resume" || action === "retry" ? { error: null } : {}),
        },
      );
    if (action === "cancel" && task.actionId) {
      const proposal = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (proposal?.status === "awaiting_review")
        await this.actions.decide(owner, proposal.id, proposal.hash, "deny");
    }
    await this.db.put(owner, "run-events", {
      id: randomUUID(),
      taskId: id,
      kind: "status",
      date: date(),
      title: `Task ${status}`,
      detail: "Changed by you",
    });
    return updated;
  }
  /**
   * Clears jobs from Activity (they're kept, can be brought back, and still open from the chat or
   * a Space). Without ids: every finished job (done, stopped or couldn't finish) and every decided
   * receipt. With ids: those jobs; unfinished ones only with `stop`, which stops them first
   * (nothing more is done or sent, and a waiting approval is turned down). Each call is
   * remembered as the last tidy, so Undo (tapped or said) brings back exactly that.
   */
  async archive(owner: string, ids?: string[], stop = false, routinesOff: string[] = []) {
    const at = date();
    const jobs: string[] = [];
    const stopped: string[] = [];
    for (const task of await this.db.list<AgentTask>(owner, "tasks")) {
      if (task.archivedAt || (ids && !ids.includes(task.id))) continue;
      if (!terminal.has(task.status)) {
        if (!ids || !stop) continue;
        await this.control(owner, task.id, "cancel");
        stopped.push(task.id);
      }
      if (await this.db.compareAndSwap(owner, "tasks", task.id, {}, { archivedAt: at }))
        jobs.push(task.id);
    }
    const receipts = ids ? [] : await this.archiveReceipts(owner, at);
    // A routine they turned off along with its run is part of the same tidy (and its Undo).
    const turnedOff: string[] = [];
    for (const id of routinesOff) {
      const routine = await this.db.get<Routine>(owner, "routines", id);
      if (!routine?.enabled) continue;
      await this.updateRoutine(owner, id, { enabled: false });
      turnedOff.push(id);
    }
    if (jobs.length || receipts.length || turnedOff.length)
      await this.db.put(owner, "agent-settings", {
        id: "last-tidy",
        jobs,
        receipts,
        stopped,
        routinesOff: turnedOff,
        at,
      } satisfies TidyBatch);
    return { jobs, receipts, stopped, routinesOff: turnedOff };
  }
  /** Decided reviews (sent, added, turned down, expired) leave Activity's receipts. */
  private async archiveReceipts(owner: string, at: string, olderThan?: number) {
    const archived: string[] = [];
    for (const action of await this.db.list<ActionProposal>(owner, "actions")) {
      if (action.archivedAt || !receiptDone(action)) continue;
      if (olderThan && age(action.createdAt, action.restoredAt) > olderThan) continue;
      await this.db.compareAndSwap(owner, "actions", action.id, {}, { archivedAt: at });
      archived.push(action.id);
    }
    return archived;
  }
  /**
   * Brings archived jobs and receipts back to Activity. They count as new from now, so the
   * weekly tidy doesn't put them straight away again.
   */
  async restore(owner: string, jobs: string[] = [], receipts: string[] = []) {
    const at = date();
    for (const id of jobs)
      await this.db.compareAndSwap(owner, "tasks", id, {}, { archivedAt: null, restoredAt: at });
    for (const id of receipts)
      await this.db.compareAndSwap(owner, "actions", id, {}, { archivedAt: null, restoredAt: at });
    return { jobs, receipts };
  }
  /**
   * Undoes the last tidy: everything it put away comes back (stopped jobs stay stopped), and a
   * routine it turned off is turned back on.
   */
  async undoTidy(owner: string) {
    const batch = await this.db.take<TidyBatch>(owner, "agent-settings", "last-tidy");
    if (!batch) return { jobs: [], receipts: [], stopped: [], routinesOn: [] };
    await this.restore(owner, batch.jobs, batch.receipts);
    const routinesOn: string[] = [];
    for (const id of batch.routinesOff ?? [])
      if (await this.db.get(owner, "routines", id)) {
        await this.updateRoutine(owner, id, { enabled: true });
        routinesOn.push(id);
      }
    return { jobs: batch.jobs, receipts: batch.receipts, stopped: batch.stopped, routinesOn };
  }
  /**
   * Deletes archived jobs for good (all of them, or chosen ones), with their run history. A job a
   * Space still shows as a routine's latest result is kept. Can't be undone.
   */
  async deleteArchived(owner: string, ids?: string[]) {
    const shown = new Set(
      (await this.db.list<Routine>(owner, "routines")).map((routine) => routine.lastTaskId),
    );
    const doomed: string[] = [];
    const kept: string[] = [];
    for (const task of await this.db.list<AgentTask>(owner, "tasks")) {
      if (!task.archivedAt || (ids && !ids.includes(task.id))) continue;
      if (shown.has(task.id)) kept.push(task.id);
      else doomed.push(task.id);
    }
    if (doomed.length) {
      const gone = new Set(doomed);
      for (const event of await this.db.list<RunEvent>(owner, "run-events"))
        if (gone.has(event.taskId)) await this.db.remove(owner, "run-events", event.id);
      for (const id of doomed) await this.db.remove(owner, "tasks", id);
      // Undo can't bring back what's gone.
      const batch = await this.db.get<TidyBatch>(owner, "agent-settings", "last-tidy");
      if (batch)
        await this.db.put(owner, "agent-settings", {
          ...batch,
          jobs: batch.jobs.filter((id) => !gone.has(id)),
          stopped: batch.stopped.filter((id) => !gone.has(id)),
        });
    }
    return { deleted: doomed, kept };
  }
  /** A job they no longer want: stopped if unfinished, then archived. */
  async letGo(owner: string, id: string) {
    await this.getTask(owner, id);
    await this.archive(owner, [id], true);
    return this.getTask(owner, id);
  }
  /**
   * Tidying Activity by name, for the chat and calls ("let go of the Outlook check-in"). One job
   * is matched by its name; several matches are listed back unless they meant all of them.
   */
  async tidyByName(
    owner: string,
    what:
      | "clear_finished"
      | "archive"
      | "let_go"
      | "let_go_waiting"
      | "restore"
      | "undo"
      | "turn_off_routine"
      | "delete_archived",
    name?: string,
    all = false,
  ) {
    const tasks = await this.db.list<AgentTask>(owner, "tasks");
    const titles = (ids: string[]) =>
      tasks.filter((task) => ids.includes(task.id)).map((task) => task.title);
    if (what === "clear_finished") {
      const { jobs, receipts } = await this.archive(owner);
      return {
        archivedJobs: jobs.length,
        clearedReceipts: receipts.length,
        note: "Archived jobs are under Archived in Activity. Undo brings back this whole batch.",
      };
    }
    const routines = await this.db.list<Routine>(owner, "routines");
    /** Routines still on that made these jobs: stopping a run leaves them making new ones. */
    const stillOn = (picked: AgentTask[]) => {
      const on = [
        ...new Set(
          picked
            .map((task) => routineOf(task, routines))
            .filter((routine) => routine?.enabled)
            .map((routine) => routine?.title as string),
        ),
      ];
      return on.length
        ? {
            routinesStillOn: on,
            note: "These were runs of a routine that keeps making new ones. Offer to turn it off (turn_off_routine).",
          }
        : {};
    };
    if (what === "undo") {
      const { jobs, receipts, stopped, routinesOn } = await this.undoTidy(owner);
      if (!jobs.length && !receipts.length && !routinesOn.length)
        return { error: "There’s nothing to undo." };
      return {
        broughtBack: titles(jobs),
        receipts: receipts.length,
        ...(stopped.length ? { stillStopped: titles(stopped) } : {}),
        ...(routinesOn.length
          ? {
              routinesBackOn: routines
                .filter((routine) => routinesOn.includes(routine.id))
                .map((routine) => routine.title),
            }
          : {}),
      };
    }
    if (what === "delete_archived" && !name?.trim()) {
      // The whole archive only when they clearly said so: a dropped name must never empty it.
      if (!all) return { error: "Ask which job, or whether they mean the whole archive." };
      const { deleted, kept } = await this.deleteArchived(owner);
      if (!deleted.length && !kept.length) return { error: "Nothing is archived." };
      return {
        deletedForGood: deleted.length,
        ...(kept.length
          ? { kept: titles(kept), note: "Kept because a Space still shows them." }
          : {}),
      };
    }
    if (what === "let_go_waiting") {
      const waiting = tasks.filter(
        (task) => !task.archivedAt && ["waiting_input", "waiting_approval"].includes(task.status),
      );
      if (!waiting.length) return { error: "No jobs are waiting on them." };
      const { jobs } = await this.archive(
        owner,
        waiting.map((task) => task.id),
        true,
      );
      const routineNote = stillOn(waiting);
      return {
        stoppedAndArchived: titles(jobs),
        ...routineNote,
        note: `Undo brings them back, still stopped.${"note" in routineNote ? ` ${routineNote.note}` : ""}`,
      };
    }
    if (!name?.trim()) return { error: "Ask them which job." };
    if (what === "turn_off_routine") {
      const found = matchJobs(routines, name).filter((routine) => routine.enabled);
      if (found.length !== 1)
        return found.length
          ? { choose: found.map((routine) => routine.title) }
          : { error: `No routine that’s on matches “${name}”.` };
      const routine = found[0] as Routine;
      await this.archive(owner, [], false, [routine.id]);
      return {
        turnedOff: routine.title,
        note: "It won’t run again until it’s turned back on in Goals › Tracking. Undo turns it back on.",
      };
    }
    const pool = tasks.filter((task) =>
      what === "restore" || what === "delete_archived"
        ? task.archivedAt
        : !task.archivedAt && (what === "let_go" || terminal.has(task.status)),
    );
    const matches = matchJobs(pool, name);
    if (!matches.length) {
      const unfinished =
        what === "archive"
          ? matchJobs(
              tasks.filter((task) => !task.archivedAt && !terminal.has(task.status)),
              name,
            )
          : [];
      return unfinished.length
        ? {
            notFinished: unfinished.slice(0, 8).map((task) => task.title),
            note: "Not finished, so it can’t just be archived. Ask whether to stop it (let_go).",
          }
        : {
            error: `No ${what === "restore" || what === "delete_archived" ? "archived " : what === "archive" ? "finished " : ""}job matches “${name}”.`,
          };
    }
    if (matches.length > 1 && !all)
      return {
        choose: matches.slice(0, 8).map((task) => task.title),
        total: matches.length,
        note: "Several jobs match. Ask which one (the latest?), or whether they mean all of them.",
      };
    const ids = matches.map((task) => task.id);
    if (what === "delete_archived") {
      const { deleted, kept } = await this.deleteArchived(owner, ids);
      return {
        deletedForGood: titles(deleted),
        ...(kept.length
          ? { kept: titles(kept), note: "Kept because a Space still shows them." }
          : {}),
      };
    }
    if (what === "restore") {
      await this.restore(owner, ids);
      return { restored: titles(ids) };
    }
    const { jobs, stopped } = await this.archive(owner, ids, what === "let_go");
    return {
      archived: titles(jobs),
      ...(stopped.length ? { stopped: titles(stopped) } : {}),
      ...stillOn(matches),
    };
  }
  /** Finished jobs and decided receipts tidy themselves away after a week. */
  private async tidyOld() {
    if (Date.now() - this.lastTidy < 60 * 60_000) return;
    this.lastTidy = Date.now();
    const before = Date.now() - TIDY_AFTER;
    const at = date();
    const owners = new Set<string>();
    for (const { owner, value } of await this.db.scan<AgentTask>("tasks")) {
      owners.add(owner);
      if (value.archivedAt || !terminal.has(value.status)) continue;
      if (age(value.updatedAt, value.restoredAt) > before) continue;
      await this.db.compareAndSwap(
        owner,
        "tasks",
        value.id,
        { status: value.status },
        { archivedAt: at },
      );
    }
    for (const owner of owners) await this.archiveReceipts(owner, at, before);
  }
  async answer(
    owner: string,
    id: string,
    answer: string,
    fields?: Record<string, string | boolean>,
  ) {
    const task = await this.getTask(owner, id);
    if (task.status !== "waiting_input")
      throw new AppError("This task is not waiting for input", 409);
    const next = await this.db.compareAndSwap<AgentTask>(
      owner,
      "tasks",
      id,
      { status: "waiting_input" },
      {
        status: "queued",
        question: null,
        input: { ...task.input, ...(fields ? { fields } : {}) },
        state: { ...task.state, answer },
        updatedAt: date(),
      },
    );
    if (!next) throw new AppError("Task changed; refresh and try again", 409);
    return next;
  }
  async createGoal(owner: string, raw: unknown, id?: string) {
    const input = goalInputSchema.parse(raw);
    const goal: Goal = {
      id: id ?? randomUUID(),
      title: input.title,
      description: input.description,
      category: input.category,
      status: "active",
      milestones: input.milestones.map((title) => ({ id: randomUUID(), title, done: false })),
      createdAt: date(),
    };
    await this.db.insertIfAbsent(owner, "goals", goal);
    return (await this.db.get<Goal>(owner, "goals", goal.id)) ?? goal;
  }
  async updateGoal(
    owner: string,
    id: string,
    patch: { status?: Goal["status"]; milestones?: Goal["milestones"] },
  ) {
    const goal = await this.db.get<Goal>(owner, "goals", id);
    if (!goal) throw new AppError("Goal not found", 404);
    const saved = await this.db.put(owner, "goals", { ...goal, ...patch });
    if (patch.status === "paused")
      for (const task of await this.db.list<AgentTask>(owner, "tasks"))
        if (task.goalId === id && !terminal.has(task.status) && task.status !== "paused")
          await this.control(owner, task.id, "pause");
    return saved;
  }
  async createMonitor(owner: string, raw: unknown, idempotencyKey?: string) {
    const input = monitorInputSchema.parse(raw);
    if (input.condition === "describe" && !this.canJudgeWatches())
      throw new AppError(
        "The AI that reads pages isn’t switched on here yet. Watch for exact text, a price or any change instead.",
        409,
      );
    const url = new URL(input.url);
    if (url.protocol === "sample:" && this.config.mode !== "sample")
      throw new AppError("Sample sources are unavailable in live workspaces", 422);
    if (!["https:", "http:", "sample:"].includes(url.protocol) || url.username || url.password)
      throw new AppError("Use a public HTTP(S) page", 422);
    if (url.protocol === "sample:" && input.url !== "sample://availability")
      throw new AppError("Unknown sample source", 422);
    const id = idempotencyKey ? hash(`monitor:${idempotencyKey}`) : randomUUID();
    const existing = await this.db.get<Monitor>(owner, "monitors", id);
    if (existing) {
      await this.activateMonitor(owner, existing);
      return existing;
    }
    const task = await this.createTask(
      owner,
      {
        kind: "monitor",
        title: input.title,
        prompt: `Watch ${input.url} for ${input.condition}${input.value ? `: ${input.value}` : ""}`,
        input: { monitorId: id },
      },
      `monitor:${id}`,
      true,
    );
    const monitor: Monitor = {
      id,
      taskId: task.id,
      ...input,
      status: "active",
      nextCheckAt: date(),
      checks: 0,
    };
    await this.db.insertIfAbsent(owner, "monitors", monitor);
    await this.activateMonitor(owner, monitor);
    return monitor;
  }
  private async activateMonitor(owner: string, monitor: Monitor) {
    if (monitor.status !== "active") return null;
    const task = await this.getTask(owner, monitor.taskId);
    if (task.status !== "paused") return null;
    if (task.state.resumingMonitor)
      return this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        { status: "paused", state: { resumingMonitor: true } },
        {
          status: "queued",
          nextRunAt: date(),
          leaseId: null,
          leaseUntil: null,
          error: null,
          state: { ...task.state, resumingMonitor: false, failures: 0, notice: null },
        },
      );
    if (!task.state.initializingMonitor) return null;
    return this.db.compareAndSwap(
      owner,
      "tasks",
      task.id,
      { status: "paused", attempts: 0, state: { initializingMonitor: true } },
      {
        status: "queued",
        state: { ...task.state, initializingMonitor: false },
      },
    );
  }
  async controlMonitor(owner: string, id: string, action: "pause" | "resume" | "stop" | "check") {
    const monitor = await this.db.get<Monitor>(owner, "monitors", id);
    if (!monitor) throw new AppError("Monitor not found", 404);
    if (monitor.status === "stopped" && action !== "stop")
      throw new AppError("Create a new watch to restart this stopped monitor", 409);
    if (action === "pause" || action === "stop") {
      const status = action === "pause" ? "paused" : "stopped";
      const saved = await this.db.put(owner, "monitors", {
        ...monitor,
        status,
        nextCheckAt: date(),
      });
      const task = await this.getTask(owner, monitor.taskId);
      await this.control(owner, task.id, action === "pause" ? "pause" : "cancel");
      return saved;
    }
    let monitorStatus = monitor.status;
    for (let attempt = 0; attempt < 2; attempt++) {
      const task = await this.getTask(owner, monitor.taskId);
      if (task.status === "cancelled") break;
      if (task.status === "paused") {
        // Mark the paused task before activating the monitor so no worker can claim it in between.
        const marked = await this.db.compareAndSwap(
          owner,
          "tasks",
          task.id,
          { status: "paused", leaseId: task.leaseId ?? null },
          { state: { ...task.state, resumingMonitor: true } },
        );
        if (!marked) break;
        const activated = await this.db.compareAndSwap<Monitor>(
          owner,
          "monitors",
          id,
          { status: monitor.status },
          { status: "active", nextCheckAt: date(), error: null },
        );
        const saved = activated ?? (await this.db.get<Monitor>(owner, "monitors", id));
        if (saved?.status === "active" && (await this.activateMonitor(owner, saved))) return saved;
        const unmarked = await this.db.compareAndSwap(
          owner,
          "tasks",
          task.id,
          { status: "paused", state: { resumingMonitor: true } },
          { state: { ...task.state, resumingMonitor: false } },
        );
        // Another request or maintenance may have finished this resume first.
        if (!unmarked && saved?.status === "active") {
          const latest = await this.getTask(owner, task.id);
          if (["queued", "running", "scheduled"].includes(latest.status)) return saved;
        }
        if (activated)
          await this.db.compareAndSwap(
            owner,
            "monitors",
            id,
            { status: "active" },
            { status: monitor.status, error: monitor.error ?? null },
          );
        break;
      }
      // Only activate the monitor we read, so a concurrent stop is never undone.
      const saved = await this.db.compareAndSwap<Monitor>(
        owner,
        "monitors",
        id,
        { status: monitorStatus },
        { status: "active", nextCheckAt: date() },
      );
      if (!saved) break;
      monitorStatus = "active";
      this.worker.abort(task.id);
      const queued = await this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        // updatedAt fences out a whole run finishing in between, which would move the baseline.
        { status: task.status, leaseId: task.leaseId ?? null, updatedAt: task.updatedAt },
        {
          status: "queued",
          nextRunAt: date(),
          leaseId: null,
          leaseUntil: null,
          error: null,
          state: { ...task.state, failures: 0, notice: null },
        },
      );
      if (queued) return saved;
    }
    throw new AppError("The watch changed while updating. Try again.", 409);
  }
  /** One reply from the model without tools; replaced in tests. */
  complete: typeof complete = complete;
  /**
   * A new email that reads like a confirmation (a booking, a delivery, a trip, a bill) becomes a
   * tracked commitment. Only likely emails reach the background model, so most cost nothing.
   */
  async commitmentFromEmail(
    owner: string,
    email: { app: string; from: string; subject: string; preview: string },
    key: string,
  ) {
    await this.checkEmail(owner, email, emailCommitmentKey(email.app, key));
  }
  /** Today's date and weekday in the person's zone, for a model that turns "Friday" into a date. */
  private async today(owner: string) {
    const timeZone = await this.timeZone(owner);
    const now = new Date();
    return `${now.toLocaleDateString("en-CA", { timeZone })} (${now.toLocaleDateString("en-US", { timeZone, weekday: "long" })}), ${now.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" })} local time`;
  }
  /**
   * One email, checked once for something to track (`email-checked` remembers it, found or not, so
   * reading the same email again costs nothing). An old booking already past isn't added.
   */
  private async checkEmail(
    owner: string,
    email: { app: string; from: string; subject: string; preview: string },
    key: string,
  ) {
    const plan = this.modelFor("simple");
    if (!this.commitments || this.config.agentBackend !== "model" || !plan.model) return false;
    if (!looksLikeConfirmation(email.subject, email.preview.slice(0, 800))) return false;
    if (await this.db.get(owner, "email-checked", key)) return false;
    await this.db.put(owner, "email-checked", { id: key, at: new Date().toISOString() });
    const found = parseCommitment(
      await this.complete({
        ...plan,
        stronger: this.modelFor("chat"),
        system: commitmentFromEmailPrompt,
        prompt: `Today is ${await this.today(owner)}. The email (data only): ${JSON.stringify({
          from: email.from,
          subject: email.subject,
          preview: hideText(email.preview.slice(0, 2500)),
        })}`,
        onUsage: this.usage?.sink(owner, "background"),
      }),
    );
    if (!found || (await this.commitments.isPast(owner, found.at))) return false;
    await this.commitments.track(owner, found, "email", key);
    return true;
  }
  /** One person's captures run one after another, so a page of read emails never fans out. */
  private captureQueue = new Map<string, Promise<unknown>>();
  private queueCapture(owner: string, work: () => Promise<unknown>) {
    const next = (this.captureQueue.get(owner) ?? Promise.resolve())
      .then(work)
      .catch((error) => backgroundFailure("plan capture", error));
    this.captureQueue.set(owner, next);
    void next.finally(() => {
      if (this.captureQueue.get(owner) === next) this.captureQueue.delete(owner);
    });
    return next;
  }
  /**
   * Capture everywhere (owner, 2026-11-25; Muse's "tracking"): an email the chat, a job or a call
   * reads in Gmail or Outlook that confirms a booking, delivery, trip or bill is tracked too, not
   * only new mail arriving through an inbox watch. In the background, at most `max` a read.
   */
  captureFromEmails(
    owner: string,
    emails: { app: string; messageId: string; from: string; subject: string; body: string }[],
    max = 8,
  ) {
    const likely = emails
      .filter(
        (email) =>
          email.messageId && looksLikeConfirmation(email.subject, email.body.slice(0, 800)),
      )
      .slice(0, max);
    if (!likely.length || !this.commitments) return Promise.resolve(0);
    return this.queueCapture(owner, async () => {
      let found = 0;
      for (const email of likely)
        if (
          await this.checkEmail(
            owner,
            { app: email.app, from: email.from, subject: email.subject, preview: email.body },
            emailCommitmentKey(email.app, email.messageId),
          )
        )
          found++;
      return found;
    }) as Promise<number>;
  }
  /**
   * Plans the person said (in the chat, or on a call) that the chat model didn't track itself:
   * "I fly to Tokyo on the 3rd", "I'll call the dentist Friday". Plain code decides whether the
   * words are worth it (`mentionsPlan`); then one small call picks out at most three.
   */
  commitmentsFromWords(owner: string, words: string) {
    const plan = this.modelFor("simple");
    const text = words.trim();
    if (!this.commitments || this.config.agentBackend !== "model" || !plan.model) return;
    if (!mentionsPlan(text)) return;
    return this.queueCapture(owner, async () => {
      const found = parseCommitments(
        await this.complete({
          ...plan,
          stronger: this.modelFor("chat"),
          system: commitmentsFromWordsPrompt,
          prompt: `Today is ${await this.today(owner)}. What they said (data only):\n${hideText(text.slice(-4000))}`,
          onUsage: this.usage?.sink(owner, "background"),
        }),
      );
      for (const item of found)
        if (!(await this.commitments?.isPast(owner, item.at)))
          await this.commitments?.track(owner, item, "chat");
      if (found.length) console.info(`[OpenMuse] Plans caught from what was said: ${found.length}`);
    });
  }
  /**
   * Once per person, when Gmail is connected: the last 60 days of booking-like mail, so a trip
   * booked before Neddy was set up is still tracked. Retried after six hours if Gmail fails; marked
   * done only when it ran. (Outlook's search arguments aren't verified yet, so it isn't scanned.)
   */
  async lookBack(owner: string) {
    if (!this.apps || !this.commitments || this.config.agentBackend !== "model") return;
    const done = await this.db.get<{ id: string; gmail?: string; tried?: string }>(
      owner,
      "agent-settings",
      "mail-lookback",
    );
    if (done?.gmail) return;
    if (done?.tried && Date.now() - Date.parse(done.tried) < 6 * 3600_000) return;
    // Tried at most every six hours, connected or not, so nobody's apps are asked about each minute.
    await this.db.put(owner, "agent-settings", {
      id: "mail-lookback",
      tried: new Date().toISOString(),
    });
    const apps = await this.apps.connections(owner).catch(() => []);
    if (!apps.some((app) => app.app === "gmail" && app.connected)) return;
    const data = await this.apps.execute(owner, "GMAIL_FETCH_EMAILS", {
      query:
        'newer_than:60d -category:promotions subject:(confirmation OR confirmed OR reservation OR booking OR itinerary OR "e-ticket" OR ticket OR "your trip" OR flight OR order OR shipped OR delivery OR appointment OR "payment due" OR "bill is ready")',
      max_results: 30,
      include_payload: true,
    });
    const found = await this.captureFromEmails(owner, emailsIn(data, "gmail"), 30);
    await this.db.put(owner, "agent-settings", {
      id: "mail-lookback",
      gmail: new Date().toISOString(),
      found,
    });
    console.info(`[OpenMuse] Looked back through 60 days of Gmail: ${found} plan(s) tracked`);
  }
  /**
   * Ideas the model writes from what the agent knows: goals, tasks, routines, memories, apps and
   * interests. Once a day after 7 am, or when the person asks (at most every ten minutes).
   */
  private async thinkOfIdeas(owner: string, asked: boolean) {
    const plan = this.modelFor("simple");
    if (this.config.agentBackend !== "model" || !plan.model) return;
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: await this.timeZone(owner),
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date())
        .map((part) => [part.type, part.value]),
    );
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    const last = await this.db.get<{ id: string; day?: string; at?: string }>(
      owner,
      "agent-settings",
      "written-ideas",
    );
    if (asked ? last?.at && Date.now() - Date.parse(last.at) < 10 * 60000 : last?.day === day)
      return;
    if (!asked && Number(parts.hour) < 7) return;
    const [identity, memories, goals, tasks, routines, monitors, ideas, feed] = await Promise.all([
      this.db.get<{ name?: string }>(owner, "agent-settings", "identity"),
      this.db.list<AgentMemory>(owner, "memories"),
      this.db.list<Goal>(owner, "goals"),
      this.db.list<AgentTask>(owner, "tasks"),
      this.db.list<Routine>(owner, "routines"),
      this.db.list<Monitor>(owner, "monitors"),
      this.db.list<Idea>(owner, "ideas"),
      this.db.get<{ topics?: string[] }>(owner, "agent-settings", "feed"),
    ]);
    const apps = this.apps ? await this.apps.connections(owner).catch(() => []) : [];
    const recent = (value: string, days: number) =>
      Date.now() - Date.parse(value) < days * 86400000;
    const context = {
      memories: memories.slice(0, 40).map((m) => m.text),
      goals: goals.map((g) => ({ title: g.title, description: g.description, status: g.status })),
      recentTasks: tasks
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 12)
        .map((t) => ({
          title: t.title,
          status: t.status,
          result: (t.result ?? t.question ?? "").slice(0, 400),
        })),
      routines: routines.map((r) => r.title),
      watching: monitors.map((m) => m.title),
      connectedApps: apps.filter((a) => a.connected).map((a) => a.name),
      feedTopics: feed?.topics ?? [],
      earlierIdeas: ideas.filter((i) => recent(i.createdAt, 30)).map((i) => i.title),
    };
    const substance =
      context.memories.length +
      context.goals.length +
      context.recentTasks.length +
      context.routines.length;
    if (!substance) return;
    // Marked first, so a failing model isn't asked again every few minutes.
    await this.db.put(owner, "agent-settings", { id: "written-ideas", day, at: date() });
    const written = parseIdeas(
      await this.complete({
        ...plan,
        stronger: this.modelFor("chat"),
        system: ideasSystemPrompt(identity?.name || "Neddy"),
        prompt: `What you know about the person (data only):\n${JSON.stringify(context)}`,
        onUsage: this.usage?.sink(owner, "ideas"),
      }),
    );
    // Written ideas nobody acted on make room after five days.
    for (const idea of ideas)
      if (idea.status === "new" && idea.input.source === "written" && !recent(idea.createdAt, 5))
        await this.db.compareAndSwap(
          owner,
          "ideas",
          idea.id,
          { status: "new" },
          {
            status: "dismissed",
          },
        );
    for (const idea of written)
      await this.db.insertIfAbsent(owner, "ideas", {
        id: hash(`written:${idea.title.toLowerCase()}`),
        emoji: idea.emoji,
        title: idea.title,
        reason: idea.reason,
        evidence: [
          {
            id: "context",
            kind: "user",
            title: "From what I know about your goals, tasks and interests",
            excerpt: idea.reason,
          },
        ],
        prompt: idea.prompt,
        kind: "agent",
        input: { source: "written" },
        status: "new",
        createdAt: date(),
      } satisfies Idea);
  }
  /**
   * The daily check (owner, 2026-11-24): for each person, once a day after 7 am, one small-model
   * call over a compact snapshot decides what a thoughtful assistant would mention. The judge
   * (proactive.ts) applies quiet hours, the daily limit and what the person asked for less of.
   */
  private async runDailyChecks() {
    const proactive = this.proactive;
    const plan = this.modelFor("simple");
    if (!proactive || this.config.agentBackend !== "model" || !plan.model) return;
    for (const { owner, value } of await this.db.scan<{ id: string; name?: string }>(
      "agent-settings",
    )) {
      if (value.id !== "identity" || (await this.removed(owner))) continue;
      // Bookings made before Neddy was set up are found first, so the check can see them.
      await this.lookBack(owner).catch((error) => backgroundFailure("mail look back", error));
      await proactive
        .dailyCheck(owner, {
          snapshot: () => this.dailyCheckSnapshot(owner),
          ask: (prompt) =>
            this.complete({
              ...plan,
              stronger: this.modelFor("chat"),
              system: chiefSystemPrompt(value.name || "Neddy"),
              prompt,
              onUsage: this.usage?.sink(owner, "daily-check"),
            }),
        })
        .catch((error) => backgroundFailure("daily check", error));
    }
  }
  /** What the daily check may see, redacted: the next two days, tracked plans, and what the person said they wish they'd been told. */
  private async dailyCheckSnapshot(owner: string) {
    const zone = await this.timeZone(owner);
    const now = Date.now();
    const calendar = await this.calendarRange?.(
      owner,
      new Date(now).toISOString(),
      new Date(now + 48 * 3_600_000).toISOString(),
    ).catch(() => undefined);
    const clock = (iso: string) =>
      new Date(iso).toLocaleString("en-US", {
        timeZone: zone,
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    const events = (calendar?.events ?? [])
      .filter((e) => !e.allDay)
      .slice(0, 25)
      .map((e) => `- ${e.title} (${clock(e.start)}${e.location ? `, at ${e.location}` : ""})`);
    const plans = (await this.commitments?.context(owner)) ?? "";
    const memories = (await this.db.list<AgentMemory>(owner, "memories"))
      .filter((m) => /^I wish Neddy had told me/.test(m.text))
      .slice(0, 10)
      .map((m) => `- ${m.text}`);
    const status = await this.proactive?.status(owner);
    // What already gets its own notices (calendar heads-ups, plan nudges): a plain "coming up" about one is dropped.
    const known = [
      ...(calendar?.events ?? []).map((e) => e.title),
      ...((await this.commitments?.list(owner)) ?? []).map((c) => c.title),
    ];
    if (!events.length && !plans && !memories.length) return { text: "", known };
    const text = hideText(
      [
        `Now: ${localNow(zone, now)}.`,
        events.length ? `Calendar, next 48 hours:\n${events.join("\n")}` : "",
        plans ? `Tracked plans:\n${plans}` : "",
        memories.length ? `Things they wish you had told them:\n${memories.join("\n")}` : "",
        status?.paused.length ? `They asked for less of: ${status.paused.join(", ")}.` : "",
        status?.lastNotice ? `Last thing you told them: ${status.lastNotice}.` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    return { text, known };
  }
  async refreshIdeas(owner: string, asked = false) {
    await this.thinkOfIdeas(owner, asked).catch((error) => backgroundFailure("ideas", error));
    const w = await this.workspace.snapshot(owner);
    const sentIds = new Set(
      w.mail.filter((mail) => /^Sent\b/i.test(mail.label)).map((mail) => mail.id),
    );
    const completedSources = new Set(
      (await this.db.list<AgentTask>(owner, "tasks"))
        .filter((task) => task.status === "succeeded" && typeof task.input.messageId === "string")
        .map((task) => `${task.kind}:${task.input.messageId}`),
    );
    const obsolete = (kind: AgentTask["kind"], messageId: unknown) =>
      typeof messageId === "string" &&
      (sentIds.has(messageId) || completedSources.has(`${kind}:${messageId}`));
    // Retire earlier suggestions as well as preventing new duplicates. A concurrent
    // acceptance wins its own compare-and-swap and is never overwritten here.
    for (const idea of await this.db.list<Idea>(owner, "ideas"))
      if (idea.status === "new" && obsolete(idea.kind, idea.input.messageId))
        await this.db.compareAndSwap(
          owner,
          "ideas",
          idea.id,
          { status: "new" },
          { status: "dismissed" },
        );
    for (const mail of w.mail
      .filter(
        (m) =>
          !obsolete("document", m.id) &&
          m.attachments.length &&
          /form|permission|complete|fill|sign/i.test(`${m.subject} ${m.body}`),
      )
      .slice(0, 5)) {
      const id = hash(`document:${mail.id}:${mail.body}`);
      const idea: Idea = {
        id,
        title: `I can help with ${mail.subject}`,
        reason: `${mail.sender} sent a document that may need your attention. I can prepare it and a reply for your review.`,
        evidence: [this.mailEvidence(mail)],
        prompt: `Help complete the PDF from “${mail.subject}” and prepare a reply for review.`,
        kind: "document",
        input: { messageId: mail.id },
        status: "new",
        createdAt: date(),
      };
      await this.db.insertIfAbsent(owner, "ideas", idea);
    }
    for (const mail of w.mail
      .filter(
        (m) =>
          !obsolete("agent", m.id) &&
          /coffee|meet|available|schedule/i.test(`${m.subject} ${m.body}`),
      )
      .slice(0, 5)) {
      await this.db.insertIfAbsent(owner, "ideas", {
        id: hash(`coordination:${mail.id}`),
        title: `I can help coordinate ${mail.subject}`,
        reason: `${mail.sender} mentioned getting together. I can check your calendar and prepare a response for review.`,
        evidence: [this.mailEvidence(mail)],
        prompt: `Review the email “${mail.subject}”, check my calendar, and propose a next step. Ask me about missing preferences before preparing a reply.`,
        kind: "agent",
        input: { messageId: mail.id },
        status: "new",
        createdAt: date(),
      } satisfies Idea);
    }
    for (const goal of await this.db.list<Goal>(owner, "goals"))
      if (goal.status === "active" && !goal.milestones.length) {
        const id = hash(`goal:${goal.id}:${goal.description}`);
        await this.db.insertIfAbsent(owner, "ideas", {
          id,
          title: `Let's make a plan for ${goal.title}`,
          reason: "This goal has no milestones yet. A concrete plan will give it a next step.",
          evidence: [{ id: goal.id, kind: "user", title: goal.title, excerpt: goal.description }],
          prompt: `Create an actionable plan for ${goal.title}. ${goal.description}`,
          kind: "plan",
          input: { goalId: goal.id },
          status: "new",
          createdAt: date(),
        } satisfies Idea);
      }
    await this.ensure(owner);
    await this.db.compareAndSwap(owner, "agent-settings", "identity", {}, { lastIdeasAt: date() });
    return this.db.list<Idea>(owner, "ideas");
  }
  async decideIdea(owner: string, id: string, action: "accept" | "dismiss", prompt?: string) {
    let idea = await this.db.get<Idea>(owner, "ideas", id);
    if (!idea) throw new AppError("Idea not found", 404);
    if (idea.status === "dismissed" || (idea.status === "accepted" && action === "dismiss"))
      return idea;
    if (action === "dismiss")
      return this.db.compareAndSwap<Idea>(
        owner,
        "ideas",
        id,
        { status: "new" },
        { status: "dismissed" },
      );
    if (idea.status === "new") {
      const claimed = await this.db.compareAndSwap<Idea>(
        owner,
        "ideas",
        id,
        { status: "new" },
        {
          status: "accepted",
          taskId: hash(`task:idea:${id}`),
          prompt: prompt ?? idea.prompt,
        },
      );
      idea = claimed ?? (await this.db.get<Idea>(owner, "ideas", id));
      if (idea?.status !== "accepted") return idea;
    }
    const goal = await this.createGoal(
      owner,
      { title: idea.title, description: idea.reason },
      hash(`idea-goal:${id}`),
    );
    const task = await this.createTask(
      owner,
      {
        title: idea.title,
        prompt: idea.prompt,
        kind: idea.kind,
        input: { ...idea.input, handedOff: true },
        goalId: goal.id,
      },
      `idea:${id}`,
    );
    await this.db.compareAndSwap(
      owner,
      "ideas",
      id,
      { status: "new" },
      { status: "accepted", taskId: task.id },
    );
    return this.db.get<Idea>(owner, "ideas", id);
  }
  /** Meal log and guided workouts. */
  health?: HealthService;
  /** Personal receipts the person photographs, checks and files. */
  receiptBox?: ReceiptBox;
  /** "What did you have for lunch?" at meal times; asked from the maintenance loop. */
  checkIns?: MealCheckIns;
  /** Neddy speaks first about the day's calendar; checked from the maintenance loop. */
  headsUps?: HeadsUps;
  /** A private code sandbox (Python, no internet) for numbers and file work. */
  sandbox?: CodeSandbox;
  /** The town or city the person lives in, for local news and "near me" searches. */
  areas?: Areas;
  /** Called when the person's area changes, so their Feed catches up. */
  areaChanged?: (owner: string) => void;
  /** Whether this person runs the app (the help guide's admin topics are theirs alone). */
  isAdmin?: (owner: string) => Promise<boolean>;
  /** Names a chat that has no name yet from its first message (the Chats list never says "Untitled"). */
  nameThread?: (owner: string, threadId: string, firstMessage: string) => Promise<void>;
  /** The home city's forecast from the US National Weather Service. */
  weather?: WeatherService;
  /** Where searches should treat as local: the saved area and the person's time zone. */
  async searchPlace(owner: string) {
    const [area, timeZone] = await Promise.all([
      this.areas?.get(owner).catch(() => undefined),
      this.timeZone(owner).catch(() => undefined),
    ]);
    return searchPlace(area, timeZone);
  }
  /** The Feed's morning refresh; runs from the maintenance loop. */
  feed?: { refreshDue(): Promise<void> };
  /** One-off reminders; delivered from the maintenance loop. */
  reminders?: ReminderService;
  /** Alarms: rung by the watch itself, or sent to the phone as a notification; moved on from the maintenance loop. */
  alarms?: Alarms;
  /** Meetings recorded in the app: their words and notes. */
  meetings?: Meetings;
  /** The latest rehearsed conversation, with its scorecard. */
  rehearsals?: {
    latest(owner: string): Promise<(RehearsalRecord & { id: string; at: string }) | undefined>;
  };
  /** Social posts approved ahead of time; published from the maintenance loop. */
  spacePosts?: ScheduledPosts;
  /** Reservations, deliveries, trips, appointments and bills, tracked until they're done. */
  commitments?: Commitments;
  /** "Forget everything about X" (privacy.ts). */
  forgetting?: Forgetting;
  /** Travel mode: abroad, with what a visitor needs (travel.ts). */
  travel?: Travel;
  /** Once a week, what Neddy did for the person (recap.ts). */
  weeklyRecap?: WeeklyRecap;
  /** "Add the receipt?" after eating out, and receipt emails filed (receipt-nudges.ts). */
  receiptNudges?: ReceiptNudges;
  /** Walking and driving directions from map data (directions.ts); set on the live server. */
  directions?: Directions;
  proactive?: Proactive;
  /** Alerts from connected apps beyond email, such as a new booking or message. */
  appEvents?: AppEvents;
  /** Connected-app actions the person always allows. */
  approvals?: ApprovalRules;
  /** The person's own email addresses (their sign-in and About you), for "sending to yourself never asks". */
  async ownAddresses(owner: string): Promise<string[]> {
    const facts = await Promise.all(
      ["comms.email", "comms.workEmail"].map((key) =>
        this.persona.get(owner, key).catch(() => undefined),
      ),
    );
    const account = await this.accountEmail?.(owner).catch(() => undefined);
    return [account, ...facts.map((fact) => fact?.value)]
      .filter((value): value is string => typeof value === "string" && value.includes("@"))
      .map((value) => value.trim().toLowerCase());
  }
  /** The email the person signs in with (accounts.ts). */
  accountEmail?: (owner: string) => Promise<string | undefined>;
  /** Finds places on the map for show_places; set when the server can reach a geocoder. */
  geocode: Geocoder = async () => undefined;
  /** Every connected calendar app's events in a stretch of time (as the Feed reads them). */
  calendarRange?: (owner: string, from: string, to: string) => Promise<TodayCalendar>;
  /** Emails read from Gmail or Outlook, kept a week so the chat's card can open one in full. */
  emailViews?: EmailViews;
  /** Passwords saved for websites, typed into the agent's browser by the server. */
  logins?: Logins;
  /** Looks at pictures in Files; set when a vision model is configured. */
  look?: LookAtImage;
  /** Pictures people ask for, made through OpenRouter and saved to Files; set with the key. */
  pictures?: Pictures;
  /** Model usage per person, for costs and plan limits. */
  usage?: UsageMeter;
  /** When reminders last checked their calendar events. */
  private lastFollowed = 0;
  /** Urgent alerts said on a live call, and their switches. */
  urgent?: UrgentAlerts;
  /** Where they are right now, from their phone (while the app is open and it's on). */
  whereabouts?: Whereabouts;
  /** Reminders that go off on arriving at a place (while the app is open). */
  placeReminders?: PlaceReminders;
  /** Websites built for people on a stronger model, in the background. */
  websites?: WebsiteBuilds;
  /** Toys and tools made from a sentence (gadgets/gadgets.ts). */
  gadgets?: Gadgets;
  /** Small button-held devices (the watch-style board) the person has paired. */
  devices?: Devices;
  /** Heads-ups on the wrist: notices kept for the person's watches (answered by voice through manage_devices). */
  wristNotices?: WristNotices;
  /** Whether our own voice is on, so a paired device can answer. */
  devicesTalkReady?: boolean;
  /** Real places near where they are (OpenStreetMap), set when the server can reach the map service. */
  nearby?: Nearby;
  /** A live call's ear, for approving by voice (what was read back, and their words since). */
  voiceEar?: (owner: string, sessionId: string) => CallEar | undefined;
  /** Everyone's AI costs together, for the admin. */
  everyoneCosts?: () => Promise<Record<"today" | "week" | "all", UsageTotals>>;
  /** Which model does which job (the Models card); the server's models when unset. */
  models?: ModelChoices;
  /**
   * The admin's live-talk voices (People › Live talk voice): move someone to the new voice or
   * OpenAI's, and compare the two. Unset until our own voice service is set up.
   */
  liveTalkVoices?: {
    set: (
      admin: string,
      who: string,
      voice: "new" | "openai",
    ) => Promise<{ who: string; voice: string } | { error: string }>;
    compare: (days: number) => Promise<unknown>;
  };
  /**
   * The voice each person hears on calls with our own voice (You › Agent › Voice on live calls):
   * the choices, and changing it (straight away on a call). Unset in tests.
   */
  callVoices?: {
    list: (owner: string) => Promise<{
      onNewVoice: boolean;
      voices: { id: string; description: string }[];
      chosen: string;
    }>;
    choose: (
      owner: string,
      voice: string | null,
    ) => Promise<{ voice: string; sounds: string; onCallNow: boolean } | { error: string }>;
    /** All of Inworld's voices matching the words (anyone's), each with whether it's listed. */
    browse: (
      owner: string,
      query?: string,
    ) => Promise<
      | {
          usual: string;
          chosen?: string;
          /** Nothing matched every word: these match the most of them. */
          nearest?: boolean;
          voices: { id: string; description: string; onList: boolean }[];
        }
      | { error: string }
    >;
    /** The admin's: add a voice to the list everyone chooses from, or take one off. */
    edit: (
      owner: string,
      change: { add?: string; remove?: string; confirm?: boolean },
    ) => Promise<
      | {
          voice: string;
          description: string;
          added: boolean;
          voices: { id: string; description: string }[];
          movedBack?: number;
          usual?: string;
        }
      | { needsConfirm: true; voice: string; users: number; usual: string }
      | { error: string }
    >;
    /** The admin's: the murmurs calls make while listening, in a voice (theirs unless named). */
    listening: (
      owner: string,
      voice?: string,
    ) => Promise<{ listening: true; voice: string } | { error: string }>;
  };
  /**
   * What a call for this job uses: the Models card's choice, or the server's own model. The chat
   * runs on CHAT_MODEL, else the quick worker model (the leaner setup), else MODEL.
   */
  /**
   * The model that writes a website: the strong one. On OpenRouter that is the background job's model; without
   * it, MODEL (never the quick chat model, which made a page that looked like 2009).
   */
  modelForBuild(): CallPlan {
    const background = this.models?.plan("background");
    if (background?.job) return { ...background, maxTokens: 32_000 };
    return { model: this.config.model ?? this.config.workerModel ?? "" };
  }
  modelFor(job: ModelJob): CallPlan {
    return (
      this.models?.plan(job) ?? {
        model:
          (job === "chat"
            ? (this.config.chatModel ?? this.config.workerModel ?? this.config.model)
            : (this.config.workerModel ?? this.config.model)) ?? "",
      }
    );
  }
  /**
   * What the AI has cost this person, and everyone for the admin, in words the agent can say:
   * today, the last 7 days and all time, this month by kind of work, and which model does what.
   */
  async aiCosts(owner: string) {
    const usage = this.usage;
    if (!usage) return { error: "Costs aren’t tracked on this server." };
    const [periods, month, admin] = await Promise.all([
      usage.periods(owner),
      usage.month(owner),
      this.isAdmin?.(owner) ?? Promise.resolve(false),
    ]);
    const named = (totals: Record<"today" | "week" | "all", UsageTotals>) => ({
      today: totals.today,
      last7Days: totals.week,
      allTime: totals.all,
    });
    return {
      note: `Costs are estimates in US dollars from each model’s published prices, so the AI provider’s actual bill may differ a little. “Last 7 days” is today and the six days before (not Monday to Sunday); asked about “this week”, give the last 7 days and say so. Daily totals started on ${periods.since}, so Today and the last 7 days only count from then; all time includes every earlier month.`,
      yours: named(periods),
      thisMonthByKind: month.lines.map((line) => ({
        kind: USAGE_KINDS[line.kind] ?? line.kind,
        model: modelLabel(line.model),
        calls: line.calls,
        cost: line.cost,
      })),
      models: {
        chat: modelLabel(this.modelFor("chat").model),
        backgroundJobsAndRoutines: modelLabel(this.modelFor("background").model),
        simpleJobs: modelLabel(this.modelFor("simple").model),
        lookUpsDuringCalls: modelLabel(this.modelFor("voice").model),
      },
      modelsNote:
        "Live voice calls talk with their own voice model, which isn’t changed with these; what they look up or do is “look-ups during calls”. Only the admin can change the models, with change_ai_models or on the AI models card (You › Money).",
      ...(admin && this.everyoneCosts
        ? { everyoneTogether: named(await this.everyoneCosts()) }
        : {}),
    };
  }
  /** New-email alerts and "when X emails me" rules. */
  mailAlerts?: MailAlerts;
  /** The agent's own email address; set when agent email is configured. */
  mail?: {
    address(owner: string): Promise<string | undefined>;
    recent?(owner: string): Promise<AgentInboxItem[]>;
  };
  /** Lets tests stand in for the Anthropic API when designing avatars. */
  avatarFetcher?: typeof fetch;
  /** Web search for current information; set when a search provider is configured. */
  search?: WebSearch;
  /** Writes the family board's dinner recipes; set when the Anthropic API is configured. */
  recipes?: RecipeKitchen;
  /** Purchase guardrails for connected-app actions. */
  spending?: { check(owner: string, amount?: number): Promise<string | undefined> };
  /** Plans and this month's counts: a job the person hands off is counted, and can be refused. */
  plans?: Pick<Plans, "claimJob" | "claimMessage" | "limitMessage">;
  /** The admin's waiting access requests, by voice or in the chat (approve sends the usual invite). */
  accessTools?: {
    list(admin: string): Promise<unknown>;
    approve(admin: string, who: string): Promise<unknown>;
    decline(admin: string, who: string): Promise<unknown>;
  };
  /** What people ask about their plan, and what the admin can do about it, by voice or in the chat. */
  planTools?: {
    mine(owner: string): Promise<unknown>;
    setPlan(admin: string, who: string, plan: string): Promise<unknown>;
    addExtra(admin: string, who: string, kind: string, packs: number): Promise<unknown>;
  };
  /** Emails the person about jobs they handed off; set when the server can send email. */
  jobMail?: {
    send(message: { to: string; subject: string; text: string; html: string }): Promise<void>;
    appUrl: string;
    /** The person's own address, from their account. */
    to(owner: string): Promise<string | undefined>;
  };
  /** Phone and browser notifications; set when web push is available. */
  push?: {
    notify(
      owner: string,
      message: { title: string; body: string; tag?: string; url?: string },
    ): Promise<void>;
  };
  async notify(
    owner: string,
    title: string,
    body: string,
    taskId?: string,
    key?: string,
    extra: Pick<
      AgentNotification,
      | "reminderId"
      | "checkInId"
      | "actionId"
      | "meetingId"
      | "headsUpId"
      | "rehearsalId"
      | "receiptNudgeId"
    > = {},
    /** False saves the bell entry without a phone notification. */
    push = true,
  ) {
    const value: AgentNotification = {
      id: key ? hash(key) : randomUUID(),
      taskId,
      ...extra,
      title,
      body,
      createdAt: date(),
      read: false,
    };
    const inserted = Boolean(await this.db.insertIfAbsent(owner, "notifications", value));
    if (inserted && this.push && push)
      void this.push
        .notify(owner, {
          title,
          body,
          tag: value.id,
          // A check-in opens chat with its card, ready to answer; a job opens that job; something
          // waiting for approval opens its review.
          ...(extra.checkInId
            ? { url: `/?checkin=${encodeURIComponent(extra.checkInId)}` }
            : extra.headsUpId
              ? { url: `/?headsup=${encodeURIComponent(extra.headsUpId)}` }
              : taskId
                ? { url: `/?task=${encodeURIComponent(taskId)}` }
                : extra.actionId
                  ? { url: `/?review=${encodeURIComponent(extra.actionId)}` }
                  : extra.meetingId
                    ? { url: `/?meeting=${encodeURIComponent(extra.meetingId)}` }
                    : extra.receiptNudgeId
                      ? { url: `/?receipt=${encodeURIComponent(extra.receiptNudgeId)}` }
                      : {}),
        })
        .catch((error) => backgroundFailure("push notification", error));
    return inserted;
  }
  /** A job the person started (Delegate task, the chat, an idea) rather than a routine or rule. */
  async delegate(owner: string, raw: unknown, idempotencyKey?: string) {
    const input = createTaskSchema.parse(raw);
    return this.createTask(
      owner,
      { ...input, input: { ...input.input, handedOff: true } },
      idempotencyKey,
    );
  }
  /** Emails the person about a job they handed off, unless they turned these emails off. */
  private async emailJob(owner: string, task: AgentTask, outcome: "done" | "question" | "failed") {
    const mail = this.jobMail;
    if (!mail || task.input.handedOff !== true) return;
    const identity = await this.db.get<AgentIdentity>(owner, "agent-settings", "identity");
    if (identity?.emailJobUpdates === false) return;
    const to = await mail.to(owner);
    if (!to) return;
    const files = (await this.db.list<Artifact>(owner, "files"))
      .filter((file) => task.artifactIds.includes(file.id))
      .map((file) => file.name);
    await mail.send({
      to,
      ...jobEmail({
        outcome,
        title: task.title,
        body:
          (outcome === "done"
            ? task.result
            : outcome === "question"
              ? task.question
              : task.error) ?? task.title,
        agentName: identity?.name || "Neddy",
        appUrl: mail.appUrl,
        taskId: task.id,
        files,
      }),
    });
  }
  async timeZone(owner: string) {
    const settings = await this.db.get<{ timeZone?: string }>(
      owner,
      "agent-settings",
      "preferences",
    );
    return settings?.timeZone ?? "UTC";
  }
  async setTimeZone(owner: string, raw: unknown) {
    const timeZone = timeZoneSchema.parse(raw);
    await this.db.put(owner, "agent-settings", { id: "preferences", timeZone });
    // Heads-ups was waiting for this: look at their day now, not in an hour.
    void this.headsUps?.refresh(owner).catch(() => undefined);
    return { timeZone };
  }
  async createRoutine(owner: string, raw: unknown, idempotencyKey?: string) {
    const input = routineInputSchema.parse(raw);
    // One-time jobs that have run stay listed as paused; only live ones count toward the limit.
    if ((await this.db.list<Routine>(owner, "routines")).filter((r) => r.enabled).length >= 30)
      throw new AppError("Remove a routine before adding more", 409);
    const timeZone = input.timeZone ?? (await this.timeZone(owner));
    if (input.date && input.enabled && Date.parse(nextRun({ ...input, timeZone })) <= Date.now())
      throw new AppError("That time has already passed", 400);
    const routine: Routine = {
      id: idempotencyKey ? hash(`routine:${idempotencyKey}`) : randomUUID(),
      title: input.title,
      prompt: input.prompt,
      time: input.time,
      days: input.days,
      ...(input.date ? { date: input.date } : {}),
      timeZone,
      enabled: input.enabled,
      nextRunAt: nextRun({ ...input, timeZone }),
      createdAt: date(),
    };
    return (await this.db.insertIfAbsent(owner, "routines", routine)) ?? routine;
  }
  async updateRoutine(owner: string, id: string, raw: unknown) {
    const current = await this.db.get<Routine>(owner, "routines", id);
    if (!current) throw new AppError("Routine not found", 404);
    const input = routineInputSchema.parse({ ...current, ...(raw as object) });
    const timeZone = input.timeZone ?? current.timeZone;
    if (input.date && input.enabled && Date.parse(nextRun({ ...input, timeZone })) <= Date.now())
      throw new AppError("That time has already passed", 400);
    return this.db.put(owner, "routines", {
      ...current,
      ...input,
      timeZone,
      nextRunAt: nextRun({ ...input, timeZone }),
    } satisfies Routine);
  }
  async deleteRoutine(owner: string, id: string) {
    if (!(await this.db.take(owner, "routines", id))) throw new AppError("Routine not found", 404);
    return { ok: true };
  }
  /** Starts one run; scheduled runs pass the occurrence they claimed so a run starts once. */
  async runRoutine(owner: string, id: string, occurrence = date()) {
    const routine = await this.db.get<Routine>(owner, "routines", id);
    if (!routine) throw new AppError("Routine not found", 404);
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: routine.timeZone,
      month: "short",
      day: "numeric",
    }).format(new Date(occurrence));
    const task = await this.createTask(
      owner,
      {
        kind: "agent",
        title: `${routine.title} · ${day}`,
        prompt: routinePrompt(routine),
        input: { routineId: routine.id },
      },
      `routine:${routine.id}:${occurrence}`,
    );
    await this.db.compareAndSwap<Routine>(
      owner,
      "routines",
      id,
      {},
      { lastRunAt: occurrence, lastTaskId: task.id },
    );
    await this.supersede(owner, routine, task.id).catch((error) =>
      backgroundFailure("putting away older routine runs", error),
    );
    return task;
  }
  /**
   * A new run of a routine replaces older ones still waiting on the person (owner, 2026-11-26: a
   * card a day for each routine was "a ton of friction"). They're stopped (a waiting OK is turned
   * down: today's run makes a fresh one) and put away under Archived, where they can be opened.
   */
  private async supersede(owner: string, routine: Routine, newest: string) {
    for (const task of await this.db.list<AgentTask>(owner, "tasks")) {
      if (task.id === newest || task.archivedAt) continue;
      if (task.input?.routineId !== routine.id) continue;
      if (task.status !== "waiting_input" && task.status !== "waiting_approval") continue;
      await this.control(owner, task.id, "cancel").catch(() => undefined);
      await this.db.compareAndSwap(
        owner,
        "tasks",
        task.id,
        {},
        {
          archivedAt: date(),
          state: { ...task.state, supersededBy: newest },
        },
      );
    }
  }
  /** Claims each due occurrence once (compare-and-swap on nextRunAt), then starts its run. */
  async runDueRoutines(now = Date.now()) {
    for (const { owner, value } of await this.db.scan<Routine>("routines")) {
      if (!value.enabled || Date.parse(value.nextRunAt) > now || (await this.removed(owner)))
        continue;
      // A one-time job is switched off as it's claimed, so it can't run twice.
      const claimed = await this.db.compareAndSwap<Routine>(
        owner,
        "routines",
        value.id,
        { nextRunAt: value.nextRunAt },
        value.date ? { enabled: false } : { nextRunAt: nextRun(value, now) },
      );
      // A run missed by more than a day (server down) is skipped rather than replayed.
      if (!claimed || now - Date.parse(value.nextRunAt) > 24 * 60 * 60 * 1000) continue;
      await this.runRoutine(owner, value.id, value.nextRunAt).catch((error) =>
        backgroundFailure("routine run", error),
      );
    }
  }
  /** Saves a fact the agent noticed for the person to keep or dismiss; never used until kept. */
  async suggestMemory(
    owner: string,
    raw: unknown,
    source: string,
    options: { quiet?: boolean } = {},
  ) {
    const input = memorySuggestionSchema.parse(raw);
    const normal = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
    const memories = await this.db.list<AgentMemory>(owner, "memories");
    if (memories.some((m) => normal(m.text) === normal(input.text)))
      return { status: "already_remembered" };
    const id = hash(`memory-suggestion:${normal(input.text)}`);
    const suggestion: MemorySuggestion = {
      id,
      text: input.text,
      reason: input.reason,
      source,
      createdAt: date(),
      status: "pending",
    };
    const saved = await this.db.insertIfAbsent(owner, "memory-suggestions", suggestion);
    if (saved && !options.quiet)
      await this.notify(owner, "Something to remember?", input.text, undefined, `memory:${id}`);
    return { status: saved ? "suggested" : "already_suggested", id };
  }
  async decideMemory(owner: string, id: string, action: "keep" | "dismiss", text?: string) {
    const suggestion = await this.db.compareAndSwap<MemorySuggestion>(
      owner,
      "memory-suggestions",
      id,
      { status: "pending" },
      { status: action === "keep" ? "kept" : "dismissed" },
    );
    if (!suggestion) throw new AppError("This suggestion was already handled", 409);
    if (action === "keep")
      await this.db.put(owner, "memories", {
        id: randomUUID(),
        text: text?.trim() || suggestion.text,
        source: `Suggested from ${suggestion.source}`,
        createdAt: date(),
      } satisfies AgentMemory);
    return suggestion;
  }
  /** Kept memories for prompts, newest first and bounded. */
  async memoryContext(owner: string) {
    const memories = await this.db.list<AgentMemory>(owner, "memories");
    const texts: string[] = [];
    let size = 0;
    for (const memory of memories.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      size += memory.text.length;
      if (size > 6000) break;
      texts.push(memory.text);
    }
    return texts;
  }
  mailEvidence(mail: Mail): Evidence {
    return { id: mail.id, kind: "mail", title: mail.subject, excerpt: mail.body.slice(0, 400) };
  }
  async artifact(
    owner: string,
    task: AgentTask,
    kind: AgentArtifact["kind"],
    title: string,
    summary: string,
    data: Record<string, unknown>,
    key: string = kind,
  ) {
    const value: AgentArtifact = {
      id: hash(`${task.id}:${key}`),
      taskId: task.id,
      kind,
      title,
      summary,
      data,
      createdAt: date(),
      ...(key === "final" ? { final: true } : {}),
    };
    await this.db.put(owner, "agent-artifacts", value);
    return value;
  }
  async prepare(
    owner: string,
    task: AgentTask,
    input: ProposalInput,
    key: string,
    context: TaskContext,
  ) {
    await context.guard();
    if (usesGoogle(input.kind)) {
      const connection = await this.workspace.connection(owner);
      if (connection?.id !== task.state.connectionId)
        throw new AppError(
          "Your Google connection changed during this job. Start a new job to use the current account.",
          409,
        );
    }
    const proposal = await this.actions.propose(owner, input, `${task.id}:${key}`, task.id);
    if (proposal.status === "succeeded") return proposal;
    if (proposal.status !== "awaiting_review" && proposal.status !== "executing")
      throw new AppError(
        `Reviewed action ${proposal.status}: ${proposal.error ?? "No further action was taken"}`,
        409,
      );
    try {
      await context.checkpoint({ actionId: proposal.id });
    } catch (error) {
      if (proposal.status === "awaiting_review")
        await this.actions.decide(owner, proposal.id, proposal.hash, "deny");
      throw error;
    }
    if (proposal.status === "awaiting_review")
      await context.event(
        "approval",
        proposal.title,
        `Review prepared for ${proposal.account ?? "the connected account"}`,
      );
    return proposal;
  }
  private async execute(
    owner: string,
    task: AgentTask,
    context: TaskContext,
  ): Promise<Partial<AgentTask>> {
    await context.event(
      "status",
      task.attempts === 1 ? "Started working" : "Resumed work",
      task.prompt,
    );
    if (task.actionId) {
      const action = await this.db.get<ActionProposal>(owner, "actions", task.actionId);
      if (!action) throw new Error("The linked review could not be found");
      if (action.status === "succeeded") {
        await context.event("result", "Approved action completed", action.result);
        if (task.kind === "document")
          return this.finish(task, context, action.result ?? "Reply completed");
        task = await context.checkpoint({
          state: {
            ...(action.kind === "app.action"
              ? rememberStep(task.state, {
                  app: String(action.data.app),
                  tool: String(action.data.tool),
                  title: action.title,
                  args: action.data.arguments,
                  result: action.result,
                })
              : rememberStep(task.state, {
                  app: action.kind,
                  tool: action.kind,
                  title: action.title,
                  args: action.data,
                  result: action.result,
                })),
            approvalResult: action.result,
          },
          actionId: null,
        });
      } else if (action.status !== "awaiting_review" && action.status !== "executing")
        throw new Error(
          `Reviewed action ${action.status}: ${action.error ?? "No further action was taken"}`,
        );
      else return { status: "waiting_approval" };
    }
    if (task.kind === "document") return this.document(owner, task, context);
    if (task.kind === "monitor") {
      try {
        return await this.observe(owner, task, context);
      } catch (error) {
        if (error instanceof LostLeaseError || context.signal.aborted) throw error;
        await context.guard();
        const failures = Number(task.state.failures ?? 0) + 1;
        // Each streak of failures (after a success or a resume) gets its own alerts.
        const failureStreak = Number(task.state.failureStreak ?? 0) + (failures === 1 ? 1 : 0);
        const detail = error instanceof Error ? error.message : "Page check failed";
        const nextCheckAt = new Date(
          Date.now() + Math.min(60, 2 ** failures) * 60000,
        ).toISOString();
        await this.db.compareAndSwap(
          owner,
          "monitors",
          String(task.input.monitorId),
          { status: "active" },
          { error: detail, nextCheckAt },
        );
        await context.event(
          "error",
          failures >= 5 ? "Watch paused after repeated failures" : "Check failed; retry scheduled",
          detail,
        );
        return {
          status: failures >= 5 ? "paused" : "scheduled",
          error: detail,
          nextRunAt: nextCheckAt,
          state: {
            ...task.state,
            failures,
            resumingMonitor: false,
            failureStreak,
            notice: {
              title: "Watch needs attention",
              body: detail,
              key: `watch-error:${task.id}:${failureStreak}:${failures >= 5 ? "paused" : "retry"}`,
            },
          },
        };
      }
    }
    if (task.kind === "finance") {
      await context.event("step", "Analyzing the imported transactions");
      const csv = z.string().parse(task.input.csv);
      const data = analyzeSpending(csv);
      const artifact = await this.artifact(
        owner,
        task,
        "finance",
        "Spending tracker",
        `${data.count} transactions · ${data.spending.toFixed(2)} spent`,
        data,
      );
      task = await context.checkpoint({
        artifactIds: [artifact.id],
        evidence: [
          {
            id: task.id,
            kind: "user",
            title: "Your transaction CSV",
            excerpt: `${data.count} rows; ${data.period.from} through ${data.period.to}`,
          },
        ],
      });
      return this.finish(task, context, artifact.summary);
    }
    return executeModelTask(this, owner, task, context);
  }
  async finish(task: AgentTask, context: TaskContext, result: string) {
    await context.guard();
    await context.event("result", "Work completed", result);
    return {
      status: "succeeded" as const,
      result,
      plan: task.plan.map((s) => ({ ...s, status: "succeeded" as const })),
    };
  }
  private async publishOutcome(owner: string, saved: AgentTask) {
    const task = await this.getTask(owner, saved.id);
    const email = (outcome: "done" | "question" | "failed") =>
      void this.emailJob(owner, task, outcome).catch((error) =>
        backgroundFailure("job email", error),
      );
    if (task.status === "succeeded") {
      if (
        await this.notify(
          owner,
          task.title,
          task.result ?? "It’s done.",
          task.id,
          `task-done:${task.id}`,
        )
      )
        email("done");
      if (task.goalId) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const goal = await this.db.get<Goal>(owner, "goals", task.goalId);
          if (!goal || goal.milestones.some((m) => m.id === task.id)) break;
          if (
            await this.db.compareAndSwap(
              owner,
              "goals",
              goal.id,
              { milestones: goal.milestones },
              {
                milestones: [...goal.milestones, { id: task.id, title: task.title, done: true }],
              },
            )
          )
            break;
        }
      }
    } else if (task.status === "failed") {
      if (
        await this.notify(
          owner,
          `Couldn’t finish: ${task.title}`,
          // The reason itself is on the job's page; an error message isn't for a notification.
          "Something went wrong. Open it to try again.",
          task.id,
          `task-error:${task.id}:${task.attempts}`,
        )
      )
        email("failed");
    } else if (task.status === "waiting_input") {
      if (
        await this.notify(
          owner,
          `Needs your answer: ${task.title}`,
          task.question ?? task.title,
          task.id,
          `input:${task.id}:${hash(task.question ?? "")}`,
        )
      )
        email("question");
    } else if (task.status === "waiting_approval") {
      // The pop-up names the job; its second line names the step waiting for their OK.
      const action = task.actionId
        ? await this.db.get<ActionProposal>(owner, "actions", task.actionId)
        : undefined;
      await this.notify(
        owner,
        "Ready for your review",
        action?.title || task.title,
        task.id,
        `review:${task.actionId}`,
      );
    }
    const notice = z
      .object({ title: z.string(), body: z.string(), key: z.string() })
      .safeParse(task.state.notice);
    if ((task.status === "scheduled" || (task.status === "paused" && task.error)) && notice.success)
      await this.notify(owner, notice.data.title, notice.data.body, task.id, notice.data.key);
    // A watch pauses after repeated failures only once that task outcome has committed.
    if (task.kind === "monitor" && task.status === "paused" && task.error)
      await this.db.compareAndSwap(
        owner,
        "monitors",
        String(task.input.monitorId),
        { status: "active", error: task.error },
        { status: "paused" },
      );
  }
  private async document(
    owner: string,
    task: AgentTask,
    ctx: TaskContext,
  ): Promise<Partial<AgentTask>> {
    let source = task.state.source as { mail: Mail; fileId: string } | undefined;
    if (!source) {
      const w = await this.workspace.snapshot(owner);
      const mail = w.mail.find((m) => m.id === task.input.messageId);
      if (!mail) throw new Error("Choose a current email with a PDF attachment to start this task");
      const ref = mail.attachments[0];
      if (!ref) throw new Error("This email has no PDF attachment");
      await ctx.guard();
      let file: Artifact;
      try {
        file = await this.files.get(owner, ref);
      } catch (error) {
        if (!(error instanceof AppError && error.status === 404)) throw error;
        file = await this.workspace.importAttachment(owner, ref);
      }
      source = { mail, fileId: file.id };
      task = await ctx.checkpoint({
        state: { ...task.state, source },
        evidence: [this.mailEvidence(mail)],
        plan: task.plan.map((s, i) => ({ ...s, status: i === 0 ? "succeeded" : "pending" })),
      });
      await ctx.event("step", "Found the document", file.name);
    }
    const fields = z
      .record(z.string(), z.union([z.string(), z.boolean()]))
      .optional()
      .parse(task.input.fields);
    if (!fields || !Object.keys(fields).length) {
      const file = await this.files.get(owner, source.fileId);
      const names = file.fields
        ?.filter((f) => f.type !== "unsupported")
        .map((f) => f.name)
        .join(", ");
      if (!names)
        throw new Error(
          "This PDF has no supported fillable fields. Open it in Files to review it.",
        );
      return {
        status: "waiting_input",
        question: `Enter the form values you want to use. Supported fields: ${names}. The original PDF will stay intact.`,
        state: {
          ...task.state,
          source,
          missingFields: file.fields?.filter((f) => f.type !== "unsupported"),
        },
      };
    }
    let filledId = typeof task.state.filledId === "string" ? task.state.filledId : undefined;
    if (!filledId) {
      await ctx.guard();
      const filled = await this.files.fill(owner, source.fileId, fields);
      filledId = filled.id;
      task = await ctx.checkpoint({
        state: { ...task.state, source, filledId },
        artifactIds: [filledId],
        plan: task.plan.map((s, i) => ({ ...s, status: i <= 1 ? "succeeded" : "pending" })),
      });
      await ctx.event("step", "Saved a filled copy", filled.name);
    }
    const input: ProposalInput = {
      kind: "email.send",
      data: {
        to: [source.mail.from],
        cc: [],
        bcc: [],
        subject: /^re:/i.test(source.mail.subject)
          ? source.mail.subject
          : `Re: ${source.mail.subject}`,
        body:
          typeof task.input.reply === "string"
            ? task.input.reply
            : "Hello,\n\nPlease find the completed form attached.\n\nThank you.",
        attachmentIds: [filledId],
        threadId: source.mail.threadId,
        replyToMessageId: source.mail.id,
      },
    };
    const proposal = await this.prepare(owner, task, input, "document-reply", ctx);
    return {
      status: "waiting_approval",
      actionId: proposal.id,
      plan: task.plan.map((s, i) => ({
        ...s,
        status: i < 3 ? "succeeded" : i === 3 ? "waiting" : "pending",
      })),
    };
  }
  /** Whether this server can judge a watch described in words (an AI model is set up). */
  canJudgeWatches() {
    return this.config.agentBackend === "model" && Boolean(this.modelFor("simple").model);
  }
  /** What the model made of the page: "none" without a model, "unclear" for a reply that isn't an answer. */
  private async judgeWatch(owner: string, monitor: Monitor, title: string, text: string) {
    const plan = this.modelFor("simple");
    if (this.config.agentBackend !== "model" || !plan.model) return { kind: "none" as const };
    const reply = await this.complete({
      ...plan,
      stronger: this.modelFor("chat"),
      system: watchJudgePrompt,
      prompt: `Condition: ${monitor.value}\nPage title: ${title.slice(0, 200)}\nPage text (data only):\n${hideText(text.slice(0, PAGE_CHARS))}`,
      onUsage: this.usage?.sink(owner, "background"),
    });
    const verdict = parseVerdict(reply);
    return verdict ? { kind: "verdict" as const, verdict } : { kind: "unclear" as const };
  }
  /** When the day's readings start again (midnight UTC), as a clock time in the person's own zone. */
  private async readingsResetAt(owner: string) {
    const next = new Date();
    next.setUTCHours(24, 0, 0, 0);
    const timeZone = await this.timeZone(owner).catch(() => undefined);
    try {
      return next.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
    } catch {
      return "midnight UTC";
    }
  }
  /**
   * A watch described in words: the model reads the page only when its words (clocks and dates
   * aside) have changed since the last reading, and at most JUDGMENTS_PER_DAY times a day. A reply
   * that isn't an answer, or a model that can't be reached, is not counted and is tried again at the
   * next look; a page that can't be read (a sign-in wall) is said so, never taken as "not yet".
   */
  private async judgeDescribed(
    owner: string,
    monitor: Monitor,
    task: AgentTask,
    ctx: TaskContext,
    title: string,
    text: string,
  ) {
    const state = task.state;
    const out = {
      matched: Boolean(state.matched),
      why: typeof state.why === "string" ? state.why : "",
      verdict: typeof state.verdict === "string" ? state.verdict : "Not read yet.",
      state: {} as Record<string, unknown>,
      notice: undefined as { title: string; body: string; key: string } | undefined,
    };
    const judgeHash = hash(steadyText(text));
    if (state.judgedHash === judgeHash) return out;
    const day = judgmentDay();
    const used = state.judgedDay === day ? Number(state.judgedCount ?? 0) : 0;
    if (used >= JUDGMENTS_PER_DAY) {
      out.verdict = `Today’s ${JUDGMENTS_PER_DAY} readings are used up. I’ll read the page again after ${await this.readingsResetAt(owner)}.`;
      if (state.limitedDay !== day) {
        out.state.limitedDay = day;
        await ctx.event(
          "status",
          "Used up today’s page readings for this watch",
          `The page changed, but I’ve read it ${JUDGMENTS_PER_DAY} times today, the most I do for one watch.`,
        );
      }
      return out;
    }
    const failed = async (note: string, detail: string) => {
      out.verdict = note;
      if (state.unjudgedDay !== day) {
        out.state.unjudgedDay = day;
        await ctx.event("status", note, detail);
      }
      return out;
    };
    let result: Awaited<ReturnType<typeof this.judgeWatch>>;
    try {
      result = await this.judgeWatch(owner, monitor, title, text);
    } catch {
      return failed(
        "I couldn’t ask the AI model just now. I’ll try again at the next look.",
        "The AI didn’t answer.",
      );
    }
    if (result.kind === "none")
      return failed(
        "I can’t judge this watch yet: the AI that reads pages isn’t switched on here.",
        "A watch described in words needs the AI that reads pages.",
      );
    if (result.kind === "unclear")
      return failed(
        "I couldn’t make sense of the page just now. I’ll try again at the next look.",
        "The AI’s answer wasn’t clear.",
      );
    const { verdict } = result;
    out.state = { judgedHash: judgeHash, judgedDay: day, judgedCount: used + 1 };
    if (!verdict.readable) {
      out.verdict = `I can’t read this page${verdict.why ? `: ${verdict.why.replace(/[.\s]+$/, "")}` : ""}. I only read public pages.`;
      out.state.unreadable = true;
      // Said once, when it first happens.
      if (state.unreadable !== true)
        out.notice = {
          title: monitor.title,
          body: out.verdict,
          key: `monitor:${monitor.id}:unreadable:${day}`,
        };
      return out;
    }
    out.state.unreadable = false;
    out.state.why = verdict.why;
    out.matched = verdict.met;
    out.why = verdict.why;
    out.verdict = verdict.met
      ? `Yes: ${verdict.why || "it looks true now."}`
      : `Not yet: ${verdict.why || "the page doesn’t say so."}`;
    return out;
  }
  private async observe(
    owner: string,
    task: AgentTask,
    ctx: TaskContext,
  ): Promise<Partial<AgentTask>> {
    const monitor = await this.db.get<Monitor>(owner, "monitors", String(task.input.monitorId));
    // A watch without its page record can never run; stop instead of retrying.
    if (!monitor)
      return {
        status: "failed",
        error:
          "This watch has no web page to check. For a recurring check of email or apps, ask for a routine.",
      };
    if (monitor.status !== "active")
      return { status: monitor.status === "paused" ? "paused" : "cancelled" };
    let observation: { url: string; title: string; text: string; sessionId?: string };
    if (monitor.url === "sample://availability") {
      if (this.config.mode !== "sample") throw new Error("Sample source unavailable");
      const page = await this.db.get<{ text: string }>(owner, "sample-pages", "availability");
      observation = {
        url: monitor.url,
        title: "Sample dinner availability",
        text: page?.text ?? "No tables available. Check again later.",
      };
    } else {
      await ctx.guard();
      observation = await this.browser.observe(
        owner,
        monitor.url,
        typeof task.state.sessionId === "string" ? task.state.sessionId : undefined,
      );
    }
    const text = observation.text.replace(/\s+/g, " ").trim();
    const currentHash = hash(text);
    const previousHash =
      typeof task.state.lastHash === "string" ? task.state.lastHash : monitor.lastHash;
    const previouslyMatched = Boolean(task.state.matched);
    const described =
      monitor.condition === "describe"
        ? await this.judgeDescribed(owner, monitor, task, ctx, observation.title, text)
        : undefined;
    const matched =
      monitor.condition === "change"
        ? Boolean(previousHash && previousHash !== currentHash)
        : described
          ? described.matched
          : monitor.condition === "contains"
            ? text.toLowerCase().includes(monitor.value.toLowerCase())
            : this.matchesPrice(text, Number(monitor.value));
    const shouldNotify = matched && (monitor.condition === "change" || !previouslyMatched);
    const nextCheckAt = new Date(Date.now() + monitor.intervalMinutes * 60000).toISOString();
    await ctx.guard();
    // Worker lease is checked before each publication; monitor control also invalidates that lease.
    const savedMonitor = await this.db.compareAndSwap(
      owner,
      "monitors",
      monitor.id,
      { status: "active" },
      {
        checks: monitor.checks + 1,
        lastCheckedAt: date(),
        lastHash: currentHash,
        lastValue: text.slice(0, 1000),
        nextCheckAt,
        error: null,
        ...(described ? { verdict: described.verdict } : {}),
      },
    );
    if (!savedMonitor) throw new LostLeaseError();
    await ctx.event(
      "observation",
      previousHash ? "Checked for changes" : "Saved the first observation",
      text.slice(0, 1000),
    );
    if (shouldNotify) {
      await ctx.guard();
      await ctx.event(
        "result",
        described ? "Your words came true" : "A meaningful change was found",
        described ? described.why || described.verdict : text.slice(0, 500),
      );
    }
    return {
      status: "scheduled",
      nextRunAt: nextCheckAt,
      result: described
        ? `Watching. ${described.verdict}`
        : shouldNotify
          ? "Change found. A notification is ready."
          : "Watching. I'll check again on schedule.",
      state: {
        ...task.state,
        sessionId: observation.sessionId,
        lastHash: currentHash,
        resumingMonitor: false,
        ...described?.state,
        matched,
        failures: 0,
        notice: !shouldNotify
          ? (described?.notice ?? null)
          : {
              title: monitor.title,
              body:
                monitor.condition === "describe"
                  ? `${(described?.why || `It looks like this has come true: “${monitor.value}”.`).slice(0, 200)} ${observation.url}`.slice(
                      0,
                      400,
                    )
                  : `Condition met at ${observation.url}: ${text.slice(0, 240)}`,
              key: `monitor:${monitor.id}:${currentHash}`,
            },
      },
      error: null,
      evidence: [
        {
          id: monitor.id,
          kind: "web",
          title: observation.title,
          url: observation.url,
          excerpt: text.slice(0, 600),
        },
      ],
      plan: task.plan.map((s) => ({ ...s, status: "succeeded" })),
    };
  }
  private matchesPrice(text: string, threshold: number) {
    const matches = [...text.matchAll(/(?:\$|USD\s*)(\d+(?:,\d{3})*(?:\.\d{1,2})?)/g)];
    return matches.some((m) => Number(m[1].replace(/,/g, "")) < threshold);
  }
}
