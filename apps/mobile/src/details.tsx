import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import {
  CalendarDays,
  Check,
  Clock3,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Globe2,
  Mail as MailIcon,
  Reply,
  RotateCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react-native";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  type ActionProposal,
  type Artifact,
  type BrowserSession,
  type CalendarEvent,
  type EmailDraft,
  type EventDraft,
  emailDraftSchema,
  eventDraftSchema,
  type Mail,
  type ProposalInput,
} from "../../../packages/domain/src";
import type { AgentArtifact } from "../../../packages/domain/src/agent";
import { appLabel } from "../../../packages/domain/src/app-names";
import { ArtifactCard, DelegateSheet, NotificationsSheet, TaskDetail } from "./agent-ui";
import { useAgentWorkspace } from "./agent-workspace";
import BrowserConsole from "./BrowserConsole";
import { BackdropSheet } from "./backdrop-ui";
import { browserAddress, browserSite } from "./browser-address";
import { ComputerSheet } from "./computer";
import DateTimeEditor from "./DateTimeEditor";
import { localDateTime, zonedInstant } from "./date-time";
import { AppEmailSheet } from "./email-cards";
import { fileExtension, fileSummary, isPdf, isPicture } from "./file-kinds";
import { GadgetSheet, GadgetsSheet } from "./gadgets-ui";
import { HelpSheet } from "./help-ui";
import { FoodLogSheet } from "./meal-checkins-ui";
import { MeetingSheet } from "./meetings-ui";
import { OnboardingSheet } from "./onboarding-ui";
import PdfReader from "./PdfReader";
import { artifactKind, savedDate } from "./plans";
import { CommitmentsSheet, RemindersSheet } from "./plans-ui";
import { ReceiptBoxSheet } from "./receipt-box-ui";
import { ReceiptSheet } from "./receipt-ui";
import { RehearsalScoreSheet, RehearseSheet } from "./rehearsal-ui";
import { ShareLinkCard } from "./share-ui";
import { codeReady, SignInReview } from "./sign-in-ui";
import {
  Button,
  Card,
  CheckRow,
  Chip,
  colors,
  dateLabel,
  Empty,
  ErrorNotice,
  Field,
  LinkRow,
  resultSummary,
  SectionHeading,
  Sheet,
  s,
  timeLabel,
} from "./ui";
import { type Detail, useWorkspace } from "./workspace";
export function Details({ detail }: { detail: Detail }) {
  const { close, navigate } = useWorkspace();
  if (detail.type === "computer") return <ComputerSheet />;
  if (detail.type === "task") return <TaskDetail taskId={detail.taskId} />;
  if (detail.type === "delegate") return <DelegateSheet prompt={detail.prompt} />;
  if (detail.type === "notifications") return <NotificationsSheet />;
  if (detail.type === "help") return <HelpSheet topic={detail.topic} />;
  if (detail.type === "backdrop") return <BackdropSheet />;
  if (detail.type === "receipt") return <ReceiptSheet info={detail.info} />;
  if (detail.type === "receipt-box") return <ReceiptBoxSheet start={detail} />;
  if (detail.type === "rehearse") return <RehearseSheet />;
  if (detail.type === "onboarding") return <OnboardingSheet />;
  if (detail.type === "rehearsalScore")
    return <RehearsalScoreSheet id={detail.id} ask={detail.ask} />;
  if (detail.type === "food") return <FoodLogSheet log={detail.log} />;
  if (detail.type === "commitments") return <CommitmentsSheet tab={detail.tab} />;
  if (detail.type === "reminders") return <RemindersSheet />;
  if (detail.type === "gadget")
    return <GadgetSheet id={detail.id} onClose={close} added={detail.added} />;
  if (detail.type === "gadgets") return <GadgetsSheet onClose={close} />;
  if (detail.type === "saved") return <SavedResultSheet artifact={detail.artifact} />;
  if (detail.type === "meeting") return <MeetingSheet id={detail.id} />;
  if (detail.type === "mail") return <MailDetail mail={detail.mail} />;
  if (detail.type === "email") return <EmailEditor draft={detail.draft} />;
  if (detail.type === "event")
    return <EventEditor event={detail.event} draft={detail.draft} neighbors={detail.neighbors} />;
  if (detail.type === "file") return <FileDetail file={detail.file} />;
  if (detail.type === "appEmail") return <AppEmailSheet email={detail.email} />;
  if (detail.type === "review")
    return <ReviewDetail initial={detail.action} restOfJob={detail.restOfJob} />;
  if (detail.type === "browser") return <BrowserDetail initial={detail.browser} />;
  return (
    <Sheet title="Your workspace" subtitle="A little room for everything." onClose={close}>
      {[
        { section: "mail" as const, title: "Mail", icon: MailIcon },
        { section: "calendar" as const, title: "Calendar", icon: CalendarDays },
        { section: "browser" as const, title: "Browser", icon: Globe2 },
        { section: "files" as const, title: "Files", icon: FileText },
        { section: "activity" as const, title: "Activity", icon: Clock3 },
        { section: "connections" as const, title: "Connections", icon: ShieldCheck },
      ].map((item) => (
        <LinkRow
          key={item.section}
          title={item.title}
          icon={item.icon}
          onPress={() => {
            navigate(item.section);
            close();
          }}
        />
      ))}
    </Sheet>
  );
}
/** A saved report, comparison, plan or tracker, drawn as it is in the task it came from. */
function SavedResultSheet({ artifact }: { artifact: AgentArtifact }) {
  const { close, open } = useWorkspace();
  const { data } = useAgentWorkspace();
  const task = data?.tasks.find((item) => item.id === artifact.taskId);
  return (
    <Sheet
      title={artifact.title}
      subtitle={`${artifactKind(artifact.kind).label} · Saved ${savedDate(artifact.createdAt)}`}
      onClose={close}
    >
      <View style={{ gap: 16 }}>
        {/* The sheet's title and subtitle already name it and say what kind it is. */}
        <ArtifactCard key={artifact.id} artifact={artifact} titled={false} />
        {!!task && (
          <Button
            icon={Clock3}
            style={{ alignSelf: "flex-start" }}
            accessibilityLabel={`See the task it came from: ${task.title}`}
            onPress={() => open({ type: "task", taskId: task.id })}
          >
            See the task it came from
          </Button>
        )}
      </View>
    </Sheet>
  );
}
function MailDetail({ mail: m }: { mail: Mail }) {
  const { workspace: w, api, refresh, open, close } = useWorkspace();
  const [error, setError] = useState("");
  const [importing, setImporting] = useState("");
  async function importAttachment(reference: string) {
    setError("");
    setImporting(reference);
    try {
      const file = await api.request<Artifact>("/api/mail/import-attachment", { reference });
      await refresh();
      open({ type: "file", file });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting("");
    }
  }
  const [thread, setThread] = useState<Mail[]>([m]);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void api
      .request<Mail[]>(`/api/mail/threads/${encodeURIComponent(m.threadId)}`)
      .then((items) => {
        if (active) setThread(items.sort((a, b) => a.date.localeCompare(b.date)));
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, m.threadId, retry]);
  return (
    <Sheet
      title={m.subject}
      subtitle={`${thread.length} message${thread.length === 1 ? "" : "s"} in this conversation`}
      onClose={close}
    >
      {loading && (
        <View style={[s.row, { gap: 10, paddingBottom: 20 }]}>
          <ActivityIndicator color={colors.blueDark} />
          <Text style={s.muted}>Loading the conversation…</Text>
        </View>
      )}
      {thread.map((message) => (
        <Card key={message.id} style={{ marginBottom: 16 }}>
          <View style={s.between}>
            <View style={{ gap: 4, flex: 1 }}>
              <Text style={s.heading}>{message.sender}</Text>
              <Text style={s.small}>{message.from}</Text>
              <Text style={s.small}>To: {message.to.join(", ")}</Text>
            </View>
            <Text style={s.small}>
              {dateLabel(message.date)} · {timeLabel(message.date)}
            </Text>
          </View>
          <View style={s.divider} />
          <Text selectable style={[s.text, { lineHeight: 25 }]}>
            {message.body}
          </Text>
          {message.attachments.map((id) => {
            const file = w.files.find((f) => f.id === id);
            return file ? (
              <LinkRow
                key={id}
                title={file.name}
                detail={`${file.pageCount} pages · PDF attachment`}
                icon={FileText}
                onPress={() => open({ type: "file", file })}
              />
            ) : (
              <Button
                key={id}
                busy={importing === id}
                icon={FileText}
                onPress={() => void importAttachment(id)}
              >
                {decodeURIComponent(id.split(":").slice(2).join(":")) || "Open attachment"}
              </Button>
            );
          })}
        </Card>
      ))}
      <ErrorNotice error={error} />
      {!!error && <Button onPress={() => setRetry(retry + 1)}>Reload conversation</Button>}
      <Button
        primary
        icon={Reply}
        style={{ alignSelf: "flex-start" }}
        onPress={() =>
          open({
            type: "email",
            draft: {
              to: [m.from],
              subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
              body: "",
              cc: [],
              bcc: [],
              attachmentIds: [],
              threadId: m.threadId,
              replyToMessageId: m.id,
            },
          })
        }
      >
        Write a reply
      </Button>
    </Sheet>
  );
}
function EmailEditor({ draft }: { draft?: Partial<EmailDraft> & { id?: string } }) {
  const { workspace: w, api, refresh, open, close, notify } = useWorkspace();
  const [to, setTo] = useState(draft?.to?.join(", ") || "");
  const [cc, setCc] = useState(draft?.cc?.join(", ") || "");
  const [bcc, setBcc] = useState(draft?.bcc?.join(", ") || "");
  const [subject, setSubject] = useState(draft?.subject || "");
  const [body, setBody] = useState(draft?.body || "");
  const [attachments, setAttachments] = useState(draft?.attachmentIds || []);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  function emails(value: string) {
    return value
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  async function save(review: boolean) {
    setBusy(review ? "review" : "draft");
    setError("");
    try {
      const parsed = emailDraftSchema.safeParse({
        to: emails(to),
        cc: emails(cc),
        bcc: emails(bcc),
        subject,
        body,
        attachmentIds: attachments,
        threadId: draft?.threadId,
        replyToMessageId: draft?.replyToMessageId,
      });
      if (!parsed.success)
        throw new Error(
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"),
        );
      if (review) {
        const action = await api.request<ActionProposal>("/api/actions", {
          kind: "email.send",
          data: parsed.data,
        });
        await refresh();
        open({ type: "review", action });
      } else {
        await api.request("/api/drafts", {
          ...parsed.data,
          ...(draft?.id ? { id: draft.id } : {}),
        });
        await refresh();
        notify("Draft saved in Neddy.");
        close();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <Sheet
      title={draft?.threadId ? "Write a reply" : "A new message"}
      subtitle={`From ${w.profile.email} · saved privately in Neddy`}
      onClose={close}
    >
      <Field
        label="To"
        value={to}
        onChangeText={setTo}
        placeholder="person@example.com"
        autoCapitalize="none"
        keyboardType="email-address"
      />
      <View style={{ flexDirection: "row", gap: 16 }}>
        <View style={{ flex: 1 }}>
          <Field
            label="Cc"
            value={cc}
            onChangeText={setCc}
            placeholder="Optional"
            autoCapitalize="none"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Field
            label="Bcc"
            value={bcc}
            onChangeText={setBcc}
            placeholder="Optional"
            autoCapitalize="none"
          />
        </View>
      </View>
      <Field
        label="Subject"
        value={subject}
        onChangeText={setSubject}
        placeholder="What’s on your mind?"
      />
      <Field
        label="Message"
        value={body}
        onChangeText={setBody}
        multiline
        placeholder="Start your message…"
        style={{ minHeight: 210 }}
      />
      {w.files.length > 0 && (
        <Card style={{ padding: 16, marginBottom: 18 }}>
          <Text style={[s.heading, { fontSize: 13, marginBottom: 5 }]}>Attachments</Text>
          {w.files.map((f) => (
            <CheckRow
              key={f.id}
              checked={attachments.includes(f.id)}
              label={`${f.name} · ${Math.max(1, Math.round(f.size / 1024))} KB`}
              onPress={() =>
                setAttachments(
                  attachments.includes(f.id)
                    ? attachments.filter((id) => id !== f.id)
                    : [...attachments, f.id],
                )
              }
            />
          ))}
        </Card>
      )}
      <ErrorNotice error={error} />
      <View style={[s.row, { gap: 10, flexWrap: "wrap" }]}>
        <Button
          primary
          icon={ShieldCheck}
          busy={busy === "review"}
          disabled={!!busy}
          onPress={() => void save(true)}
        >
          Review email
        </Button>
        <Button
          icon={Save}
          busy={busy === "draft"}
          disabled={!!busy}
          onPress={() => void save(false)}
        >
          Save draft
        </Button>
      </View>
      <Text style={[s.small, { marginTop: 13 }]}>
        You’ll review the exact recipients, message, and attachments before anything is sent.
      </Text>
    </Sheet>
  );
}
function EventEditor({
  event: e,
  draft,
  neighbors,
}: {
  event?: CalendarEvent;
  draft?: EventDraft;
  neighbors?: CalendarEvent[];
}) {
  const seed = e || draft;
  const { workspace: w, api, open, close, refresh } = useWorkspace();
  const initialStart = new Date();
  initialStart.setMinutes(0, 0, 0);
  initialStart.setHours(initialStart.getHours() + 1);
  const [title, setTitle] = useState(seed?.title || "");
  const [start, setStart] = useState(seed?.start || initialStart.toISOString());
  const [end, setEnd] = useState(
    seed?.end || new Date(initialStart.getTime() + 3600000).toISOString(),
  );
  const [allDay, setAllDay] = useState(seed?.allDay || false);
  const [zone, setZone] = useState(
    seed?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [location, setLocation] = useState(seed?.location || "");
  const [description, setDescription] = useState(seed?.description || "");
  const [attendees, setAttendees] = useState(seed?.attendees.join(", ") || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const conflicts = (neighbors || w.events).filter(
    (item) =>
      item.id !== e?.id &&
      Date.parse(start) < Date.parse(item.end) &&
      Date.parse(end) > Date.parse(item.start),
  );
  async function propose(remove = false) {
    setBusy(true);
    setError("");
    try {
      let data: ProposalInput;
      if (remove && e) {
        data = {
          kind: "calendar.delete",
          data: { eventId: e.id, calendarId: e.calendarId, title: e.title },
        };
      } else {
        const parsed = eventDraftSchema.safeParse({
          calendarId: e?.calendarId || draft?.calendarId || "primary",
          title,
          start,
          end,
          allDay,
          timeZone: zone,
          location,
          description,
          attendees: attendees
            .split(/[,;\n]/)
            .map((a) => a.trim())
            .filter(Boolean),
        });
        if (!parsed.success)
          throw new Error(
            parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"),
          );
        data = e
          ? { kind: "calendar.update", data: { ...parsed.data, eventId: e.id } }
          : { kind: "calendar.create", data: parsed.data };
      }
      const action = await api.request<ActionProposal>("/api/actions", data);
      await refresh();
      open({ type: "review", action });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={e ? "Make a little time" : "Something to look forward to"}
      subtitle={
        e ? "Edit this event, then review your changes." : "Create an event in your calendar."
      }
      onClose={close}
    >
      <Field
        label="Event title"
        value={title}
        onChangeText={setTitle}
        placeholder="What are you making time for?"
      />
      <CheckRow
        label="All-day event"
        checked={allDay}
        onPress={() => {
          try {
            if (!allDay) {
              const local = localDateTime(start, zone);
              const endDay = new Date(`${local.date}T12:00:00Z`);
              endDay.setUTCDate(endDay.getUTCDate() + 1);
              setStart(local.date);
              setEnd(endDay.toISOString().slice(0, 10));
            } else {
              setStart(zonedInstant(start, "09:00", zone));
              setEnd(zonedInstant(start, "10:00", zone));
            }
            setAllDay(!allDay);
            setError("");
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          }
        }}
      />
      <DateTimeEditor
        label="Starts"
        value={start}
        onChange={setStart}
        timeZone={zone}
        allDay={allDay}
      />
      <DateTimeEditor label="Ends" value={end} onChange={setEnd} timeZone={zone} allDay={allDay} />
      {allDay && (
        <Text style={[s.small, { marginBottom: 15 }]}>
          The end date is the day after the last day of your event.
        </Text>
      )}
      <Field
        label="Time zone"
        value={zone}
        onChangeText={setZone}
        placeholder="America/Los_Angeles"
      />
      <Field
        label="Location or meeting link"
        value={location}
        onChangeText={setLocation}
        placeholder="Optional"
      />
      <Field
        label="Attendees"
        value={attendees}
        onChangeText={setAttendees}
        placeholder="Email addresses, separated by commas"
      />
      <Field
        label="Notes"
        value={description}
        onChangeText={setDescription}
        multiline
        placeholder="Anything else to keep in mind?"
      />
      {!!conflicts.length && (
        <Card style={{ backgroundColor: colors.orange, padding: 16, marginBottom: 16 }}>
          <Text style={s.heading}>This time overlaps</Text>
          {conflicts.map((c) => (
            <Text key={c.id} style={s.muted}>
              {c.title} · {timeLabel(c.start, c.timeZone)}–{timeLabel(c.end, c.timeZone)}
            </Text>
          ))}
        </Card>
      )}
      <ErrorNotice error={error} />
      <View style={[s.row, { gap: 10, flexWrap: "wrap" }]}>
        <Button primary icon={ShieldCheck} busy={busy} onPress={() => void propose()}>
          Review {e ? "changes" : "event"}
        </Button>
        {e && (
          <Button icon={Trash2} disabled={busy} danger onPress={() => void propose(true)}>
            Review deletion
          </Button>
        )}
      </View>
    </Sheet>
  );
}
function ReviewDetail({
  initial,
  restOfJob = false,
}: {
  initial: ActionProposal;
  /** Ticked on the card before See details: kept here. */
  restOfJob?: boolean;
}) {
  const { workspace: w, api, refresh, close, open } = useWorkspace();
  const [local, setLocal] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action =
    local.status !== initial.status ? local : w.actions.find((a) => a.id === initial.id) || local;
  const d = action.data;
  const pending = action.status === "awaiting_review";
  // "Always allow" for connected-app actions: this one action, or everything in the app.
  const [allow, setAllow] = useState<"none" | "job" | "hour" | "action" | "app">(
    restOfJob && initial.taskId ? "job" : "none",
  );
  // A code the site sent, typed here for a sign-in: used once, never saved.
  const [code, setCode] = useState("");
  const needsCode = action.kind === "browser.signin" && d.step === "code" && !d.savedCode;
  async function decide(decision: "approve" | "deny") {
    setBusy(true);
    setError("");
    try {
      if (decision === "approve" && allow !== "none" && allow !== "job")
        await api.request("/api/approval-rules", {
          app: String(d.app || ""),
          ...(allow !== "app" ? { tool: String(d.tool || "") } : {}),
          ...(allow === "hour" ? { hours: 1 } : {}),
        });
      const result = await api.request<ActionProposal>(`/api/actions/${action.id}/decide`, {
        decision,
        hash: action.hash,
        ...(needsCode && decision === "approve" ? { code } : {}),
        ...(decision === "approve" && allow === "job" ? { restOfJob: true } : {}),
      });
      setCode("");
      setLocal(result);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function edit() {
    setBusy(true);
    setError("");
    try {
      let next: Detail;
      if (action.kind === "email.send")
        next = { type: "email", draft: emailDraftSchema.parse(action.data) };
      else {
        const draft = eventDraftSchema.parse(action.data);
        if (action.kind === "calendar.update") {
          const eventId = action.data.eventId;
          if (typeof eventId !== "string" || !eventId)
            throw new Error("The event reference is missing. Open the event in Calendar again.");
          next = { type: "event", event: { ...draft, id: eventId } };
        } else next = { type: "event", draft };
      }
      await api.request(`/api/actions/${action.id}/decide`, {
        decision: "deny",
        hash: action.hash,
      });
      await refresh();
      open(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const agentMail = action.kind === "agent_email.send";
  const app = action.kind === "app.action";
  const step = action.kind === "browser.step";
  const signin = action.kind === "browser.signin";
  return (
    <Sheet
      title={pending ? "One last look" : action.title}
      subtitle={
        w.mode === "sample"
          ? "This is a sample, so nothing is really sent."
          : step || signin
            ? "Your agent does this on the website only after you approve."
            : "Review this exact action before it changes your connected account."
      }
      onClose={close}
    >
      <View style={[s.row, { gap: 13, marginBottom: 21 }]}>
        <View style={[s.iconBox, { backgroundColor: colors.lavender }]}>
          <ShieldCheck size={22} color={colors.text} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={s.heading}>{action.title}</Text>
          <Text style={s.small}>
            {step ? "Website step" : signin ? "Website sign-in" : action.kind.replace(".", " · ")}
          </Text>
        </View>
        <Chip tint={pending ? colors.lavender : colors.green}>
          {action.status.replace(/_/g, " ")}
        </Chip>
      </View>
      <ReviewBody
        action={action}
        code={pending ? code : ""}
        onCode={pending ? setCode : undefined}
        onSubmit={() => !busy && void decide("approve")}
      />
      <ErrorNotice error={error || action.error} />
      {!!action.result && (
        <Card style={{ marginTop: 16, backgroundColor: colors.green, padding: 18 }}>
          <Text selectable style={s.text}>
            {resultSummary(action.result)}
          </Text>
        </Card>
      )}
      {pending ? (
        <>
          <Text style={[s.small, { marginVertical: 17 }]}>
            Review expires{" "}
            {new Date(action.expiresAt).toLocaleString(undefined, {
              year: "numeric",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
              timeZoneName: "short",
            })}
            . Your approval applies only to the details shown above.
          </Text>
          {app && typeof d.amountUsd !== "number" && (
            <View style={{ gap: 4, marginBottom: 14 }}>
              {/* One choice: how much to skip asking from now on (none, by default). */}
              <Text role="heading" aria-level={4} style={[s.label, { color: colors.mutedStrong }]}>
                Skip asking next time
              </Text>
              <View role="radiogroup" aria-label="Skip asking next time">
                <CheckRow
                  radio
                  label="No, ask me each time"
                  checked={allow === "none"}
                  onPress={() => setAllow("none")}
                />
                {action.taskId ? (
                  <CheckRow
                    radio
                    label={restOfJobLabel(String(d.app || ""))}
                    detail={REST_OF_JOB_DETAIL}
                    checked={allow === "job"}
                    onPress={() => setAllow("job")}
                  />
                ) : null}
                <CheckRow
                  radio
                  label="Don’t ask again for the next hour"
                  checked={allow === "hour"}
                  onPress={() => setAllow("hour")}
                />
                <CheckRow
                  radio
                  label={`Always allow “${toolLabel(String(d.app || ""), String(d.tool || ""))}” in ${appLabel(String(d.app || ""))} without asking`}
                  checked={allow === "action"}
                  onPress={() => setAllow("action")}
                />
                <CheckRow
                  radio
                  label={`Always allow everything in ${appLabel(String(d.app || ""))}, except deleting, cancelling and paying`}
                  checked={allow === "app"}
                  onPress={() => setAllow("app")}
                />
              </View>
              <Text style={s.small}>Change this any time under You › Apps › Always allowed.</Text>
            </View>
          )}
          <View style={[s.row, { gap: 10, flexWrap: "wrap" }]}>
            <Button
              primary
              icon={Check}
              busy={busy}
              disabled={needsCode && !codeReady(code)}
              onPress={() => void decide("approve")}
            >
              {approveLabel(action, w.mode === "sample")}
            </Button>
            {action.kind !== "calendar.delete" && !app && !step && !signin && !agentMail && (
              <Button icon={Edit3} disabled={busy} onPress={() => void edit()}>
                Edit details
              </Button>
            )}
            <Button icon={X} disabled={busy} onPress={() => void decide("deny")}>
              Don’t proceed
            </Button>
          </View>
        </>
      ) : (
        <Button style={{ alignSelf: "flex-start", marginTop: 19 }} onPress={close}>
          Done
        </Button>
      )}
    </Sheet>
  );
}
/** What an action will do, exactly: shared by the review sheet and the Approve card on a call. */
export function ReviewBody({
  action,
  code,
  onCode,
  onSubmit,
  onCall = false,
  style,
}: {
  action: ActionProposal;
  code: string;
  onCode?: (code: string) => void;
  onSubmit: () => void;
  /** On a live call: nothing here may open another sheet (it would end the call). */
  onCall?: boolean;
  /** Inside another card: no box of its own. */
  style?: ViewStyle;
}) {
  const { workspace: w, api, open } = useWorkspace();
  const d = action.data;
  const agentMail = action.kind === "agent_email.send";
  const email = action.kind === "email.send" || agentMail;
  const app = action.kind === "app.action";
  const step = action.kind === "browser.step";
  const signin = action.kind === "browser.signin";
  const stepBrowser = step || signin ? w.browsers.find((b) => b.id === d.sessionId) : undefined;
  return (
    <Card style={{ gap: 13, ...style }}>
      {agentMail ? (
        <ReviewLine label="From" value={`${String(d.from || "")} (your agent)`} />
      ) : (
        !app &&
        !step &&
        !signin && <ReviewLine label="Account" value={action.account || w.profile.email} />
      )}
      {step ? (
        <>
          <ReviewLine label="Website" value={String(d.site || "")} />
          <ReviewLine label="Page" value={String(d.pageTitle || d.url || "")} />
          <ReviewLine
            label="Your agent will"
            value={
              d.action === "press"
                ? "Press Enter to send the form"
                : `Click “${String(d.element || "")}”`
            }
          />
          {stepBrowser?.status === "active" && stepBrowser.previewUrl && (
            <Image
              source={{ uri: api.url(stepBrowser.previewUrl) }}
              resizeMode="contain"
              accessibilityLabel={`The page on ${String(d.site || "the site")} right now`}
              style={{
                width: "100%",
                height: 220,
                borderRadius: 10,
                backgroundColor: colors.subtle,
              }}
            />
          )}
          <Text style={s.small}>
            Your agent does this only if the page still shows “{String(d.element || "")}” on{" "}
            {String(d.site || "the site")}.
            {stepBrowser?.status === "active"
              ? onCall
                ? " To check or change anything first, take control of the browser after the call."
                : " To check or change anything first, take control of the browser."
              : ""}
          </Text>
          {stepBrowser?.status === "active" && !onCall && (
            <Button
              small
              icon={Globe2}
              style={{ alignSelf: "flex-start" }}
              onPress={() => open({ type: "browser", browser: stepBrowser })}
            >
              Take control
            </Button>
          )}
        </>
      ) : signin ? (
        <SignInReview
          data={d}
          previewUrl={
            stepBrowser?.status === "active" && stepBrowser.previewUrl
              ? api.url(stepBrowser.previewUrl)
              : undefined
          }
          code={code}
          onCode={onCode}
          onSubmit={onSubmit}
        />
      ) : app ? (
        <>
          <ReviewLine label="App" value={String(d.app || "")} />
          <ReviewLine label="Action" value={String(d.tool || "")} />
          <ReviewLine label="What will happen" value={String(d.summary || "")} />
          {typeof d.amountUsd === "number" && (
            <ReviewLine label="Amount" value={`$${d.amountUsd.toFixed(2)} (USD)`} />
          )}
          <View style={s.divider} />
          <Text style={s.label}>Exact details sent</Text>
          <Text
            selectable
            style={[
              s.text,
              {
                fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                fontSize: 12,
                lineHeight: 19,
              },
            ]}
          >
            {JSON.stringify(d.arguments ?? {}, null, 2)}
          </Text>
          <Text style={s.small}>
            Only these details are sent. Depending on the action, the app may notify other people.
          </Text>
        </>
      ) : email ? (
        <>
          <ReviewLine label="To" value={arrayText(d.to)} />
          {!agentMail && (
            <>
              <ReviewLine label="Cc" value={arrayText(d.cc) || "None"} />
              <ReviewLine label="Bcc" value={arrayText(d.bcc) || "None"} />
            </>
          )}
          <ReviewLine label="Subject" value={String(d.subject || "")} />
          {agentMail && !!d.inReplyTo && (
            <ReviewLine label="Sent as" value="A reply in the same thread" />
          )}
          <View style={s.divider} />
          <Text selectable style={[s.text, { lineHeight: 25 }]}>
            {String(d.body || "")}
          </Text>
          <View style={s.divider} />
          <Text style={s.label}>Attachments</Text>
          {agentMail ? (
            <Text style={s.muted}>No attachments</Text>
          ) : Array.isArray(d.attachmentIds) && d.attachmentIds.length ? (
            d.attachmentIds.map((id) => {
              const file = w.files.find((f) => f.id === id);
              return (
                <Text key={String(id)} style={s.text}>
                  {file?.name || String(id)} · version {String(id).slice(-8)}
                </Text>
              );
            })
          ) : (
            <Text style={s.muted}>No attachments</Text>
          )}
        </>
      ) : (
        <>
          <ReviewLine label="Event" value={String(d.title || "")} />
          {action.kind !== "calendar.delete" && (
            <>
              <ReviewLine
                label="Starts"
                value={
                  d.allDay
                    ? String(d.start || "")
                    : `${dateLabel(String(d.start || ""), { year: "numeric", month: "short", day: "numeric", timeZone: String(d.timeZone || "UTC") })} · ${timeLabel(String(d.start || ""), String(d.timeZone || "UTC"))}`
                }
              />
              <ReviewLine
                label="Ends"
                value={
                  d.allDay
                    ? `${String(d.end || "")} (exclusive)`
                    : `${dateLabel(String(d.end || ""), { year: "numeric", month: "short", day: "numeric", timeZone: String(d.timeZone || "UTC") })} · ${timeLabel(String(d.end || ""), String(d.timeZone || "UTC"))}`
                }
              />
              <ReviewLine label="Time zone" value={String(d.timeZone || "")} />
              <ReviewLine label="All day" value={d.allDay ? "Yes" : "No"} />
              <ReviewLine label="Location" value={String(d.location || "None")} />
              <ReviewLine label="Attendees" value={arrayText(d.attendees) || "Just you"} />
              <ReviewLine label="Notes" value={String(d.description || "None")} />
            </>
          )}
          <ReviewLine label="Calendar" value={String(d.calendarId || "primary")} />
          <Text style={s.small}>
            {action.kind === "calendar.delete"
              ? "This removes the event and may notify its attendees."
              : "Attendees may receive an invitation or update from your connected calendar."}
          </Text>
        </>
      )}
    </Card>
  );
}

/** The Approve button's words: what approving does. */
export function approveLabel(action: ActionProposal, sample = false) {
  const d = action.data;
  const app = action.kind === "app.action";
  const step = action.kind === "browser.step";
  const signin = action.kind === "browser.signin";
  const email = action.kind === "email.send" || action.kind === "agent_email.send";
  return app && typeof d.amountUsd === "number"
    ? `Approve purchase · $${d.amountUsd.toFixed(2)}`
    : signin
      ? d.step === "code"
        ? "Approve · enter the code"
        : `Approve · sign in as ${String(d.username || "you")}`
      : step
        ? `Approve · ${d.action === "press" ? "send the form" : `click “${String(d.element || "")}”`}`
        : app
          ? "Approve & run"
          : sample
            ? "Approve locally"
            : email
              ? "Approve & send"
              : "Approve change";
}
/** An app's action in words: GOOGLEDRIVE_CREATE_FILE_FROM_TEXT is "Create file from text". */
export const toolLabel = (app: string, tool: string) => {
  const words = tool
    .replace(new RegExp(`^${app.replace(/[^A-Za-z0-9]/g, "")}_`, "i"), "")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : "this action";
};
/** One OK for a job: its later steps in this app go ahead without asking. */
export const restOfJobLabel = (app: string) =>
  `Let this job do its other ${appLabel(app)} steps without asking`;
export const REST_OF_JOB_DETAIL = "Deleting, cancelling and paying still ask.";
export { appLabel };

function arrayText(value: unknown) {
  return Array.isArray(value) ? value.map(String).join(", ") : "";
}
function ReviewLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.label}>{label}</Text>
      <Text selectable style={s.text}>
        {value}
      </Text>
    </View>
  );
}
function FileDetail({ file: f }: { file: Artifact }) {
  const { api, refresh, open, close } = useWorkspace();
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      (f.fields || [])
        .filter((field) => field.type !== "unsupported")
        .map((field) => [
          field.name,
          field.type === "checkbox" ? field.value === "true" || field.value === "Yes" : field.value,
        ]),
    ),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = api.url(f.url || `/api/files/${f.id}/content`);
  async function fill() {
    setBusy(true);
    setError("");
    try {
      const file = await api.request<Artifact>(`/api/files/${f.id}/fill`, { fields: values });
      await refresh();
      open({ type: "file", file });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    setError("");
    try {
      if (Platform.OS === "web") {
        await Linking.openURL(url);
        return;
      }
      const target = `${FileSystem.cacheDirectory}${f.id}.${fileExtension(f)}`;
      await FileSystem.downloadAsync(url, target, {
        headers: { Authorization: `Bearer ${api.token}` },
      });
      if (await Sharing.isAvailableAsync())
        await Sharing.shareAsync(target, {
          mimeType: f.mimeType,
          ...(isPdf(f) ? { UTI: "com.adobe.pdf" } : {}),
        });
      else throw new Error("Sharing is not available on this device.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <Sheet title={f.name} subtitle={`${fileSummary(f)} · ${f.source}`} onClose={close} wide>
      {isPicture(f) ? (
        <Image
          source={{ uri: url }}
          resizeMode="contain"
          accessibilityLabel={f.name}
          style={{ width: "100%", height: 480, borderRadius: 12, backgroundColor: colors.subtle }}
        />
      ) : isPdf(f) ? (
        <PdfReader url={url} token={api.token} pageCount={f.pageCount} />
      ) : (
        <DocumentText id={f.id} />
      )}
      <View style={[s.row, { gap: 10, marginVertical: 18, flexWrap: "wrap" }]}>
        <Button icon={Download} onPress={() => void share()}>
          {Platform.OS === "web" ? "Open / download" : "Save or share"}
        </Button>
        <Button
          icon={Send}
          onPress={() => open({ type: "email", draft: { attachmentIds: [f.id] } })}
        >
          Attach to email
        </Button>
      </View>
      <ShareLinkCard fileId={f.id} name={f.name} />
      {f.fields && f.fields.length > 0 && (
        <Card>
          <SectionHeading title="Fill this form" />
          <Text style={[s.muted, { marginBottom: 18 }]}>
            Add your details below. Saving creates a new copy and keeps the original intact.
          </Text>
          {f.fields.map((field) =>
            field.type === "unsupported" ? (
              <Text key={field.name} style={s.muted}>
                {field.name} · this field type is not supported
              </Text>
            ) : field.type === "checkbox" ? (
              <CheckRow
                key={field.name}
                checked={!!values[field.name]}
                label={field.name.replace(/_/g, " ").replace(/^./, (s) => s.toUpperCase())}
                onPress={() => setValues({ ...values, [field.name]: !values[field.name] })}
              />
            ) : (
              <Field
                key={field.name}
                label={field.name.replace(/_/g, " ").replace(/^./, (s) => s.toUpperCase())}
                value={String(values[field.name] || "")}
                onChangeText={(value) => setValues({ ...values, [field.name]: value })}
              />
            ),
          )}
          <Button primary icon={Save} busy={busy} onPress={() => void fill()}>
            Save filled copy
          </Button>
        </Card>
      )}
      <ErrorNotice error={error} />
      <Text style={[s.small, { marginTop: 15 }]}>
        Added {dateLabel(f.createdAt)}
        {f.parentId ? " · filled copy" : ""}
      </Text>
    </Sheet>
  );
}
/** The text of a Word, Excel, CSV or text file, as the agent reads it. */
function DocumentText({ id }: { id: string }) {
  const { api } = useWorkspace();
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    void api.request<{ text: string; more?: string }>(`/api/files/${id}/text`).then(
      (value) =>
        setText(
          value.text.replace(/^--- Page \d+ ---\n/gm, "").trim() + (value.more ? "\n\n…" : ""),
        ),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [api, id]);
  return (
    <Card style={{ maxHeight: 480 }}>
      <ErrorNotice error={error} />
      {text === undefined && !error ? (
        <ActivityIndicator color={colors.blueDark} />
      ) : (
        <ScrollView>
          <Text selectable style={[s.text, { lineHeight: 23 }]}>
            {text || "This document has no text."}
          </Text>
        </ScrollView>
      )}
    </Card>
  );
}
function BrowserDetail({ initial }: { initial: BrowserSession }) {
  const { workspace: w, api, refresh, close, notify } = useWorkspace();
  const [local, setLocal] = useState(initial);
  const [url, setUrl] = useState(initial.url);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const latest = w.browsers.find((b) => b.id === initial.id);
  const browser = {
    ...(latest && latest.updatedAt > local.updatedAt ? latest : local),
    consoleUrl: local.consoleUrl,
    previewUrl: local.previewUrl,
  };
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void api
      .request<BrowserSession>(`/api/browsers/${initial.id}`)
      .then((session) => {
        if (active) {
          setLocal(session);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [api, initial.id, retry]);
  async function importDownloads() {
    setBusy(true);
    setError("");
    try {
      const result = await api.request<{
        files: Artifact[];
        failures: { name: string; message: string }[];
      }>(`/api/browsers/${browser.id}/import-downloads`, {});
      await refresh();
      if (result.failures.length)
        setError(
          result.failures.map((failure) => `${failure.name}: ${failure.message}`).join("\n"),
        );
      const files = result.files;
      notify(
        files.length
          ? `${files.length} PDF download${files.length === 1 ? "" : "s"} added to Files.`
          : "No new PDF downloads in this session.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function mutate(end = false) {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.request<BrowserSession>(
        `/api/browsers/${browser.id}/${end ? "close" : browser.status === "closed" ? "reopen" : "navigate"}`,
        end ? {} : { url: browserAddress(url) },
      );
      setLocal(result);
      setUrl(result.url);
      await refresh();
      if (end) close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={browserSite(browser.url)}
      subtitle={`${browser.status} · updated ${timeLabel(browser.updatedAt)}`}
      onClose={close}
      wide
    >
      <View style={[s.row, { gap: 10, marginBottom: 16 }]}>
        <View style={{ flex: 1 }}>
          <Field
            label="Website address"
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            keyboardType="url"
            onSubmitEditing={() => void mutate()}
          />
        </View>
        <Button primary busy={busy} disabled={loading || !url.trim()} onPress={() => void mutate()}>
          {browser.status === "closed" ? "Reopen" : browser.status === "error" ? "Reconnect" : "Go"}
        </Button>
      </View>
      <ErrorNotice error={error} />
      {loading ? (
        <View style={[s.row, { gap: 10, paddingVertical: 24 }]}>
          {error ? (
            <Button onPress={() => setRetry(retry + 1)}>Retry connection</Button>
          ) : (
            <>
              <ActivityIndicator color={colors.blueDark} />
              <Text style={s.muted}>Connecting to your browser…</Text>
            </>
          )}
        </View>
      ) : browser.status === "active" && browser.consoleUrl ? (
        <BrowserConsole url={api.url(browser.consoleUrl)} />
      ) : browser.status === "active" && browser.previewUrl ? (
        <Image
          source={{ uri: api.url(browser.previewUrl) }}
          style={{ width: "100%", height: 450, backgroundColor: colors.canvas }}
          resizeMode="contain"
        />
      ) : (
        <Empty
          icon={Globe2}
          title={
            browser.status === "closed" ? "This session is closed" : "Preview is not available"
          }
          detail={
            browser.status === "closed"
              ? "Your profile and downloads are saved. Reopen to continue where you left off."
              : "Reconnect to continue with your saved browser profile."
          }
        />
      )}
      <View style={[s.row, { gap: 10, marginTop: 18, flexWrap: "wrap" }]}>
        {!loading && browser.status === "active" && browser.consoleUrl && (
          <Button
            icon={ExternalLink}
            onPress={() => void Linking.openURL(api.url(browser.consoleUrl || ""))}
          >
            Open browser in a window
          </Button>
        )}
        {!loading && (
          <Button icon={RotateCw} disabled={busy} onPress={() => setRetry(retry + 1)}>
            Refresh connection
          </Button>
        )}
        {!loading && browser.status !== "closed" && (
          <Button icon={Download} busy={busy} onPress={() => void importDownloads()}>
            Import PDF downloads
          </Button>
        )}
        {!loading && browser.status !== "closed" && (
          <Button icon={X} danger busy={busy} onPress={() => void mutate(true)}>
            Close session
          </Button>
        )}
      </View>
    </Sheet>
  );
}
