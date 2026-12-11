import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import type { CallPlan } from "../engine/tanstack-agent.ts";
import { AppError } from "../errors.ts";
import { backgroundFailure } from "../log.ts";
import { MINI_APP_POLICY } from "../mini-apps.ts";
import type { UsageSink } from "../usage.ts";
import { saysHedge, saysNo, saysYes } from "../voice-approval.ts";
import { checkGadget, type GadgetProblem, type PlayMetrics, playProblems } from "./checks.ts";
import { assembleGadget, type GadgetParts } from "./kit.ts";
import {
  changePrompt,
  fixPrompt,
  gadgetSystemPrompt,
  newGadgetPrompt,
  parseGadgetReply,
} from "./prompt.ts";
import { buildWatch, watchColour, watchId, watchParts, watchPrompt, watchTitle } from "./watch.ts";

/**
 * Gadgets (owner, 2026-12-09, after MetaMuse's Charm ad): small toys and tools Neddy makes from a sentence
 * ("a whoopee cushion that farts when I sit on it", "a Magic 8-Ball", "a math game for my son"), played in
 * the app, front and centre on Home. Built on the strong model inside the play kit (kit.ts), checked as
 * code and played once in a real browser before anyone sees it. A change rebuilds from the working gadget
 * plus the change. Shared by a link that never expires (until turned off): anyone can play it in a
 * browser, and someone with Neddy can add their own copy. Later they also run on the watch.
 */
export interface Gadget {
  id: string;
  title: string;
  description?: string;
  emoji: string;
  color: string;
  uses: string[];
  /** What it was made from and each change since, oldest first (a few kept). */
  asks: string[];
  /** The working gadget, for playing and for the next change. Missing until the first build finishes. */
  parts?: GadgetParts;
  version: number;
  status: "building" | "ready" | "failed";
  stage?: string;
  /** While a change is being made the last version still plays. */
  change?: string;
  /** A change that didn't go in, kept so "Try the change again" (or "try that again") can redo it. */
  failedChange?: string;
  buildStartedAt?: string;
  error?: string;
  /** What the checks still found when the last build ended (empty is clean). */
  problems?: string[];
  /** Whether it was opened and tapped in a real browser, not only checked as code. */
  played?: boolean;
  /** A copy added from someone's share link: its title there. */
  copiedFrom?: string;
  /** The watch version (people with a watch): a Lua program the watch runs itself (watch.ts). */
  watch?: GadgetWatch;
  createdAt: string;
  updatedAt: string;
}
export interface GadgetWatch {
  /** The program; missing until the first watch build works. */
  lua?: string;
  /** The phone version it was made from (the watch fetches again when it changes). */
  version: number;
  status: "building" | "ready" | "failed";
  /** What the check still found (looks, not errors: a version that can't run isn't kept). */
  problems?: string[];
  /** Why the last watch build didn't work, in our own words. */
  error?: string;
  /** What the watch reported when this version stopped working on it, and when. */
  stopped?: string;
  stoppedAt?: string;
  /** Watch-only rebuilds of this phone version so far (a fix for the watch): part of the number the watch fetches by. */
  fix?: number;
  builtAt?: string;
  /** When the watch build in progress started (a restart mid-build leaves it "building": settle() reaps it). */
  startedAt?: string;
  /** When the last watch build failed (older gadgets try again a day later). */
  failedAt?: string;
}
/** The number the watch fetches a program by: the phone version and how many watch-only fixes it has had. */
export const watchNumber = (w: Pick<GadgetWatch, "version" | "fix">) =>
  w.version * 100 + (w.fix ?? 0);
/** Watch-only fixes a person can ask for in a day (each is one strong-model call; they don't count toward GADGET_BUILDS_PER_DAY). */
export const WATCH_FIXES_PER_DAY = 10;
/** How long "it" in "fix it" means the gadget that just stopped on the watch. */
export const JUST_STOPPED_MS = 10 * 60_000;
/** What the app sees of the watch version: never the program. */
export interface GadgetWatchView {
  state: "ready" | "building" | "failed";
  stopped?: string;
}
export type GadgetView = Omit<Gadget, "parts" | "asks" | "watch"> & {
  ready: boolean;
  shared: boolean;
  watch?: GadgetWatchView;
};
/** One row of the watch's Gadgets list: its short id, name, colour, the version to fetch, and r ready / m being made / q waiting its
 * turn for a watch version (older gadgets, 10 a day) / p phone only. */
export interface WatchListItem {
  id: string;
  t: string;
  c: string;
  v: number;
  s: "r" | "m" | "q" | "p";
}
/** How many gadgets the watch keeps (UI_GAD_MAX in neddy_ui.h). */
const WATCH_LIST_MAX = 40;
/** Older gadgets get a watch version when a watch connects: a few a day, so a big collection doesn't run up a bill at once. */
const WATCH_BACKFILL_PER_DAY = 10;

interface GadgetShare {
  /** The link's code, hashed. */
  id: string;
  owner: string;
  gadgetId: string;
  createdAt: string;
}
interface OwnLink {
  id: string;
  gadgetId: string;
  url: string;
  createdAt: string;
}

const KIND = "gadgets";
const SHARES = "gadget-shares";
const LINKS = "gadget-links";
/** Each build uses the strong model: a person's limit in any 24 hours (changes count too)… */
export const GADGET_BUILDS_PER_DAY = 25;
/** …and everyone's together, so a crowd of accounts can't run up the bill. */
export const GADGET_BUILDS_PER_DAY_ALL = 400;
const AT_ONCE = 2;
const MAX_GADGETS = 60;
const DAY_MS = 24 * 60 * 60_000;
const DEADLINE_MS = 6 * 60_000;
const ORPHAN_AFTER_MS = 90_000;
const MAX_ASK = 2000;
/** "Try again", "retry", "have another go": asking again, not a new wish. */
const RETRY_WORDS =
  /^\s*(please\s+)?(try( it| making it| that)? again|retry|have another go|give it another (go|try))\W*$/i;
const ASKS_KEPT = 8;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface GadgetDeps {
  plan: () => CallPlan;
  complete: (
    options: CallPlan & { system: string; prompt: string; onUsage?: UsageSink },
  ) => Promise<string>;
  usage?: (owner: string) => UsageSink | undefined;
  /** Opens the gadget in a browser with no network and taps it, when the browser worker is there. */
  play?: (html: string) => Promise<PlayMetrics[] | undefined>;
  ready: () => boolean;
  /** Where share links point (the api's public address). */
  publicUrl: string;
  /** The app's address, for "Add to my Neddy". */
  appUrl?: string;
  notify?: (owner: string, title: string, body: string, key: string) => Promise<void>;
  /** Everyone's build starts ("gadget-starts"), for the server-wide limit. */
  everyone?: () => Promise<{ at: string }[]>;
  /** Whether this person has a watch: only then is a watch version made (one more model call a build). */
  hasWatch?: (owner: string) => Promise<boolean>;
  /** While gadgets are paused, only the admin can make and test them. */
  isAdmin?: (owner: string) => Promise<boolean>;
  /** Overrides GADGETS_PAUSED (tests). */
  paused?: boolean;
  now?: () => number;
}
/**
 * The switch to pause gadgets for everyone but the admin. Paused on 2026-12-11 (a tic-tac-toe that didn't play, a Magic 8-Ball
 * that kept answering by itself); back on the same day after the real play test and the tested starting points, once the owner
 * had tried both on his Android phone. Set to true to pause again (and hide the website's gadget sections and say so in Help).
 */
export const GADGETS_PAUSED = false;

/** Opens a gadget in the browser worker (no network) at phone width and taps it once. */
export function workerPlayer(config: Pick<Config, "workerUrl" | "workerToken">) {
  if (!config.workerUrl || !config.workerToken) return undefined;
  return async (html: string): Promise<PlayMetrics[] | undefined> => {
    const response = await fetch(`${config.workerUrl}/render`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.workerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ html, widths: [390], play: true }),
      signal: AbortSignal.timeout(70_000), // (the play-through itself takes ~20 s; the worker allows 55)
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { pages?: { metrics: PlayMetrics }[] };
    return body.pages?.map((p) => p.metrics);
  };
}

/** The page as it's played: the mini app policy first, then the gadget. */
export function gadgetDocument(gadget: Pick<Gadget, "title" | "parts" | "color">) {
  const parts = gadget.parts;
  if (!parts) throw new AppError("That gadget isn’t finished yet.", 409);
  const esc = (text: string) =>
    text.replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
    );
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${MINI_APP_POLICY}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>${esc(gadget.title)}</title>${assembleGadget(parts)}`;
}

/** Messages written here are said as they are; anything else (a provider's error text) is logged only. */
const OWN_MESSAGES = new Set<string>();
const own = (message: string) => {
  OWN_MESSAGES.add(message);
  return new Error(message);
};
function ownMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return OWN_MESSAGES.has(message) ? message : "Something went wrong while making it.";
}

/** What a notice says when a gadget, or a change to one, didn't work out (the same wherever it fails). */
function failure(gadget: Pick<Gadget, "title" | "parts">) {
  if (gadget.parts)
    return {
      title: `Your change to ${gadget.title} didn’t go in`,
      body: "The earlier version still plays. Open it from Home › Gadgets and tap Try the change again.",
    };
  return {
    title:
      gadget.title === "New gadget"
        ? "Your gadget didn’t get made"
        : `Your ${gadget.title} didn’t get made`,
    body: "Open it from Home › Gadgets and tap Try again.",
  };
}

export interface BuildResult {
  parts: GadgetParts;
  html: string;
  problems: GadgetProblem[];
  played: boolean;
  rounds: number;
}

/**
 * Request in, working gadget out: the model writes it inside the kit, the code checks run, a browser opens
 * and taps it, and the model fixes what's found (one more round). The best version seen is kept.
 */
export async function buildGadget(
  opening: string,
  deps: {
    complete: (system: string, prompt: string) => Promise<string>;
    play?: (html: string) => Promise<PlayMetrics[] | undefined>;
    progress?: (stage: string) => Promise<void> | void;
    rounds?: number;
  },
): Promise<BuildResult> {
  const rounds = Math.max(1, deps.rounds ?? 2);
  const progress = async (stage: string) => {
    try {
      await deps.progress?.(stage);
    } catch {
      // Only a nicety.
    }
  };
  const unsafe = (r: { problems: GadgetProblem[] }) => r.problems.some((p) => p.safety);
  const broken = (r: { problems: GadgetProblem[] }) => r.problems.some((p) => p.breaking);
  let best: BuildResult | undefined;
  let prompt = opening;
  for (let round = 1; round <= rounds; round++) {
    await progress(round === 1 ? "Putting it together" : "Fixing a few things");
    const reply = await deps.complete(gadgetSystemPrompt, prompt);
    const parsed = parseGadgetReply(reply);
    if ("error" in parsed) {
      prompt = `${opening}\n\nYour last reply couldn't be used: ${parsed.error} Reply again in exactly the four-part format.`;
      continue;
    }
    const html = assembleGadget(parsed.parts);
    await progress("Checking it");
    const problems = checkGadget(parsed.parts, html);
    let played = false;
    let attempted = false;
    // Played whenever it's safe to, even with small problems: a gadget is never kept without being played.
    if (deps.play && !problems.some((p) => p.safety || p.breaking)) {
      attempted = true;
      await progress("Trying it out");
      const pages = await deps
        .play(
          gadgetDocument({
            title: parsed.parts.title,
            parts: parsed.parts,
            color: parsed.parts.color,
          }),
        )
        .catch(() => undefined);
      if (pages?.length) {
        played = true;
        problems.push(...playProblems(pages));
      }
    }
    // The player itself failed (the browser worker down or busy): not the gadget's fault.
    if (attempted && !played)
      problems.push({ message: "It couldn't be tried out.", breaking: true, untried: true });
    const result: BuildResult = { parts: parsed.parts, html, problems, played, rounds: round };
    if (
      !best ||
      (unsafe(best) && !unsafe(result)) ||
      (!unsafe(result) && broken(best) && !broken(result)) ||
      (!unsafe(result) &&
        broken(best) === broken(result) &&
        result.problems.length < best.problems.length) ||
      (result.problems.length === best.problems.length && result.played && !best.played)
    )
      best = result;
    if (!result.problems.length) break;
    if (result.problems.some((p) => p.untried)) break; // (the player is down: asking the model again can't help)
    if (round < rounds)
      prompt = fixPrompt(
        opening,
        reply,
        problems.map((p) => p.message),
      );
  }
  if (!best) throw own("Something in it came out wrong.");
  if (unsafe(best))
    throw own(
      "It kept trying to reach the internet, which gadgets can’t do, so it was thrown away. Try again, maybe in different words.",
    );
  // A gadget that doesn't work, or was never played, is never shown (owner, 2026-12-11: a tic-tac-toe that didn't play went out
  // because its tryout hadn't run). Say so, and keep the request for Try again.
  if (best.problems.some((p) => p.untried))
    throw own("It couldn’t be tried out just now, so it wasn’t kept. Try again in a minute.");
  if (broken(best) || (deps.play && !best.played))
    throw own(
      "It didn’t work when I played it, even after fixing it, so it wasn’t kept. Try again, maybe in different words.",
    );
  return best;
}

export class Gadgets {
  private readonly running = new Map<string, Promise<void>>();
  private readonly starting = new Map<string, Promise<unknown>>();
  private readonly watchListeners = new Set<(owner: string) => void>();
  private readonly backfills = new Map<string, Promise<void>>();
  private readonly watchRunning = new Set<string>();
  private readonly backfilled = new Map<string, number[]>();
  constructor(
    private readonly db: Store,
    private readonly deps: GadgetDeps,
  ) {}
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  get available() {
    return this.deps.ready();
  }
  /** Whether this person can make and see gadgets now (see GADGETS_PAUSED). */
  async open(owner: string) {
    if (!(this.deps.paused ?? GADGETS_PAUSED)) return true;
    return (await this.deps.isAdmin?.(owner).catch(() => false)) ?? false;
  }
  private async view(owner: string, gadget: Gadget): Promise<GadgetView> {
    const { parts, asks: _asks, watch, ...rest } = gadget;
    const links = await this.db.list<OwnLink>(owner, LINKS);
    const watchView: GadgetWatchView | undefined = !watch
      ? undefined
      : {
          state: watch.status === "building" ? "building" : watch.lua ? "ready" : "failed",
          ...(watch.stopped && watch.lua ? { stopped: watch.stopped } : {}),
        };
    return {
      ...rest,
      ready: Boolean(parts),
      shared: links.some((l) => l.gadgetId === gadget.id),
      ...(watchView ? { watch: watchView } : {}),
    };
  }
  /** A build nobody is running (the server restarted) is closed as interrupted. */
  private async settle(owner: string, gadget: Gadget) {
    gadget = await this.settleWatch(owner, gadget);
    if (gadget.status !== "building" || this.running.has(gadget.id)) return gadget;
    if (this.now() - Date.parse(gadget.buildStartedAt ?? gadget.updatedAt) < ORPHAN_AFTER_MS)
      return gadget;
    const next: Gadget = {
      ...gadget,
      status: gadget.parts ? "ready" : "failed",
      error: "It was interrupted while being made.",
      stage: undefined,
      change: undefined,
      ...(gadget.parts && gadget.change ? { failedChange: gadget.change } : {}),
    };
    await this.db.put(owner, KIND, next);
    await this.deps
      .notify?.(owner, failure(gadget).title, failure(gadget).body, `gadget:${gadget.id}`)
      .catch(() => undefined);
    return next;
  }
  private async all(owner: string) {
    const out: Gadget[] = [];
    for (const g of await this.db.list<Gadget>(owner, KIND)) out.push(await this.settle(owner, g));
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async list(owner: string) {
    const all = await this.all(owner);
    return Promise.all(all.map((g) => this.view(owner, g)));
  }
  private async find(owner: string, id: string) {
    const gadget = await this.db.get<Gadget>(owner, KIND, id);
    if (!gadget) throw new AppError("That gadget was deleted. It can be made again.", 404);
    return this.settle(owner, gadget);
  }
  async get(owner: string, id: string) {
    return this.view(owner, await this.find(owner, id));
  }
  /** Finds one by a spoken or typed name ("the magic 8 ball"). */
  async named(owner: string, name: string) {
    const want = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!want) return undefined;
    const all = await this.all(owner);
    const words = (t: string) =>
      t
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    return (
      all.find((g) => words(g.title) === want) ??
      all.find((g) => words(g.title).includes(want) || want.includes(words(g.title))) ??
      all.find((g) =>
        want
          .split(" ")
          .filter((w) => w.length > 2)
          .every((w) => words(`${g.title} ${g.description ?? ""}`).includes(w)),
      )
    );
  }
  async document(owner: string, id: string) {
    return gadgetDocument(await this.find(owner, id));
  }

  /**
   * Starts making a gadget (or, with `of`, a change to one) and returns at once; it's ready in about a
   * minute. A doubled request while one is being made returns the same one.
   */
  start(owner: string, input: { ask: string; name?: string; of?: string }) {
    const turn = (this.starting.get(owner) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.begin(owner, input));
    this.starting.set(owner, turn);
    return turn;
  }
  private async begin(owner: string, input: { ask: string; name?: string; of?: string }) {
    if (!this.available) return { reason: "no-model" as const };
    if (!(await this.open(owner))) return { reason: "paused" as const };
    const ask = input.ask.trim().slice(0, MAX_ASK);
    if (ask.length < 3) return { reason: "thin" as const };
    const all = await this.all(owner);
    const existing = input.of ? all.find((g) => g.id === input.of) : undefined;
    if (input.of && !existing) return { reason: "gone" as const };
    if (existing?.status === "building")
      return { gadget: await this.view(owner, existing), already: true };
    const twin = all.find((g) => g.status === "building" && !existing && g.asks.at(-1) === ask);
    if (twin) return { gadget: await this.view(owner, twin), already: true };
    if (all.filter((g) => g.status === "building").length >= AT_ONCE)
      return { reason: "busy" as const };
    if (!existing && all.length >= MAX_GADGETS) return { reason: "full" as const };
    const since = this.now() - DAY_MS;
    const started = (await this.db.list<{ id: string; at: string }>(owner, "gadget-starts")).filter(
      (s) => Date.parse(s.at) > since,
    );
    if (started.length >= GADGET_BUILDS_PER_DAY) return { reason: "limit" as const };
    if (this.deps.everyone) {
      const everyone = await this.deps.everyone().catch(() => []);
      if (
        everyone.filter((start) => Date.parse(start.at) > since).length >= GADGET_BUILDS_PER_DAY_ALL
      )
        return { reason: "busy-server" as const };
    }
    const at = new Date(this.now()).toISOString();
    // One that never got made is made again from what was asked; words beyond "try again" are added to it.
    const retry = existing && !existing.parts;
    const extra = retry && !RETRY_WORDS.test(ask) ? ask : undefined;
    // "Try again" on one that works redoes the change that didn't go in; with none, there's nothing to redo.
    let change = ask;
    if (existing?.parts && RETRY_WORDS.test(ask)) {
      if (!existing.failedChange) return { reason: "what-change" as const };
      change = existing.failedChange;
    }
    const gadget: Gadget = existing
      ? {
          ...existing,
          ...(extra ? { asks: [...existing.asks, extra].slice(-ASKS_KEPT) } : {}),
          status: "building",
          stage: "Getting started",
          ...(retry ? { change: undefined } : { change }),
          failedChange: undefined,
          buildStartedAt: at,
          error: undefined,
        }
      : {
          id: randomUUID(),
          title: (input.name?.trim() || "New gadget").slice(0, 60),
          emoji: "✨",
          color: "#FF5A5F",
          uses: [],
          asks: [ask],
          version: 0,
          status: "building",
          stage: "Getting started",
          buildStartedAt: at,
          createdAt: at,
          updatedAt: at,
        };
    await this.db.put(owner, KIND, gadget);
    // Starts are kept apart from the gadgets, so deleting one doesn't give a build back.
    await this.db.put(owner, "gadget-starts", { id: randomUUID(), at });
    for (const old of await this.db.list<{ id: string; at: string }>(owner, "gadget-starts"))
      if (Date.parse(old.at) <= since) await this.db.remove(owner, "gadget-starts", old.id);
    const run = this.run(owner, gadget.id, existing && !retry ? change : undefined).finally(() =>
      this.running.delete(gadget.id),
    );
    this.running.set(gadget.id, run);
    return { gadget: await this.view(owner, gadget) };
  }
  /** Waits for builds in flight (tests and shutdown). */
  async settled() {
    await Promise.all([...this.running.values()]);
    await Promise.all([...this.backfills.values()]);
  }
  private async patch(owner: string, id: string, patch: Partial<Gadget>) {
    const current = await this.db.get<Gadget>(owner, KIND, id);
    if (current) await this.db.put(owner, KIND, { ...current, ...patch });
  }
  private async run(owner: string, id: string, change?: string) {
    const gadget = await this.db.get<Gadget>(owner, KIND, id);
    if (!gadget) return;
    try {
      const plan = this.deps.plan();
      const sink = this.deps.usage?.(owner);
      const opening =
        change && gadget.parts
          ? changePrompt(gadget.parts, change, gadget.asks)
          : newGadgetPrompt(gadget.asks.join("\n"));
      const work = buildGadget(opening, {
        complete: (system, prompt) =>
          this.deps.complete({
            ...plan,
            maxTokens: Math.max(plan.maxTokens ?? 0, 16_000),
            system,
            prompt,
            ...(sink ? { onUsage: sink } : {}),
          }),
        ...(this.deps.play ? { play: this.deps.play } : {}),
        progress: (stage) => this.patch(owner, id, { stage }),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(own("It took too long and was stopped.")), DEADLINE_MS);
        timer.unref?.();
      });
      const built = await Promise.race([work, late]).finally(() => clearTimeout(timer));
      // Deleted while it was being made: it stays deleted, and nobody is told it's ready.
      const latest = await this.db.get<Gadget>(owner, KIND, id);
      if (!latest) return;
      const asks = change ? [...latest.asks, change].slice(-ASKS_KEPT) : latest.asks;
      const title = await this.uniqueTitle(owner, built.parts.title, id);
      await this.db.put<Gadget>(owner, KIND, {
        ...latest,
        title,
        ...(built.parts.description ? { description: built.parts.description } : {}),
        emoji: built.parts.emoji,
        color: built.parts.color,
        uses: built.parts.uses,
        parts: built.parts,
        asks,
        version: latest.version + 1,
        status: "ready",
        stage: undefined,
        change: undefined,
        error: undefined,
        problems: built.problems.map((p) => p.message),
        played: built.played,
        updatedAt: new Date(this.now()).toISOString(),
      });
      await this.deps
        .notify?.(
          owner,
          `${built.parts.emoji} ${title} is ready`,
          change
            ? "Your change is in. Open it from Home › Gadgets."
            : "Open it from Home › Gadgets, or just ask to play it.",
          `gadget:${id}`,
        )
        .catch(() => undefined);
      this.watchChanged(owner);
      // Then the watch's own version of it (only for people with a watch), from the version just made.
      await this.makeWatch(owner, id);
    } catch (error) {
      backgroundFailure("a gadget build", error);
      const latest = await this.db.get<Gadget>(owner, KIND, id);
      if (!latest) return;
      await this.db
        .put<Gadget>(owner, KIND, {
          ...latest,
          status: latest.parts ? "ready" : "failed",
          stage: undefined,
          change: undefined,
          ...(latest.parts && change ? { failedChange: change } : {}),
          error: ownMessage(error),
          updatedAt: new Date(this.now()).toISOString(),
        })
        .catch(() => undefined);
      // A failure is told too, or "it shows up on Home when it's ready" waits forever.
      await this.deps
        .notify?.(owner, failure(latest).title, failure(latest).body, `gadget:${id}`)
        .catch(() => undefined);
    }
  }
  /** Whether this person has a watch (so their gadgets get a watch version). */
  async hasWatch(owner: string) {
    return (await this.deps.hasWatch?.(owner).catch(() => false)) ?? false;
  }
  /** Watches learn about changes to the list (a new gadget, a new version, a deletion). */
  onWatchChange(listener: (owner: string) => void) {
    this.watchListeners.add(listener);
    return () => this.watchListeners.delete(listener);
  }
  private watchChanged(owner: string) {
    for (const listener of this.watchListeners) {
      try {
        listener(owner);
      } catch {
        // A watch that can't be told now hears the list when it next connects.
      }
    }
  }
  /**
   * The watch version of a gadget: written by the strong model from the phone version, run on both watch screens in a real Lua
   * (watch.ts), one fix round. Only for people with a watch. When it doesn't work the gadget is phone-only on the watch's list
   * (an older watch version keeps playing until a newer one works).
   */
  private async makeWatch(owner: string, id: string, fix = false) {
    if (!(await this.deps.hasWatch?.(owner).catch(() => false))) return;
    const gadget = await this.db.get<Gadget>(owner, KIND, id);
    if (!gadget?.parts) return;
    const version = gadget.version;
    await this.patch(owner, id, {
      watch: {
        ...(gadget.watch ?? { version: 0 }),
        status: "building",
        error: undefined,
        startedAt: new Date(this.now()).toISOString(),
      },
    });
    this.watchRunning.add(id);
    this.watchChanged(owner);
    try {
      const plan = this.deps.plan();
      const sink = this.deps.usage?.(owner);
      const parts = gadget.parts;
      const work = buildWatch(
        watchPrompt({
          title: gadget.title,
          ...(gadget.description ? { description: gadget.description } : {}),
          asks: gadget.asks,
          phone: { html: parts.html, css: parts.css ?? "", js: parts.js },
          ...(gadget.watch?.stopped ? { stopped: gadget.watch.stopped } : {}),
        }),
        {
          complete: (system, prompt) =>
            this.deps.complete({
              ...plan,
              maxTokens: Math.max(plan.maxTokens ?? 0, 12_000),
              system,
              prompt,
              ...(sink ? { onUsage: sink } : {}),
            }),
        },
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_r, reject) => {
        timer = setTimeout(() => reject(new Error("the watch version took too long")), DEADLINE_MS);
        timer.unref?.();
      });
      const built = await Promise.race([work, late]).finally(() => clearTimeout(timer));
      const latest = await this.db.get<Gadget>(owner, KIND, id);
      if (!latest || latest.version !== version) return; // deleted, or a newer version came meanwhile (its own watch build follows)
      await this.db.put<Gadget>(owner, KIND, {
        ...latest,
        watch: {
          lua: built.lua,
          version,
          // A fix for the watch keeps the phone version's number and adds one, so the watch fetches it again.
          ...(fix && latest.watch?.version === version ? { fix: (latest.watch.fix ?? 0) + 1 } : {}),
          status: "ready",
          ...(built.problems.length ? { problems: built.problems } : {}),
          builtAt: new Date(this.now()).toISOString(),
        },
      });
    } catch (error) {
      backgroundFailure("a gadget's watch version", error);
      const latest = await this.db.get<Gadget>(owner, KIND, id);
      if (!latest || latest.version !== version) return;
      await this.db
        .put<Gadget>(owner, KIND, {
          ...latest,
          watch: {
            ...(latest.watch ?? { version: 0 }),
            status: latest.watch?.lua ? "ready" : "failed",
            error: "The watch version didn’t work, so it plays on the phone only for now.",
            failedAt: new Date(this.now()).toISOString(),
          },
        })
        .catch(() => undefined);
    } finally {
      this.watchRunning.delete(id);
      this.watchChanged(owner);
    }
  }
  /** A watch build nobody is running (the server restarted) ends as failed; an older watch version keeps playing. */
  private async settleWatch(owner: string, gadget: Gadget) {
    const w = gadget.watch;
    if (w?.status !== "building" || this.watchRunning.has(gadget.id)) return gadget;
    if (this.now() - Date.parse(w.startedAt ?? gadget.updatedAt) < DEADLINE_MS + 60_000)
      return gadget;
    const next: Gadget = {
      ...gadget,
      watch: {
        ...w,
        status: w.lua ? "ready" : "failed",
        failedAt: new Date(this.now()).toISOString(),
      },
    };
    await this.db.put(owner, KIND, next);
    return next;
  }
  /** Gadgets made before this person had a watch (or before watches had gadgets) get a watch version, a few a day. */
  ensureWatch(owner: string) {
    if (this.backfills.has(owner)) return;
    const job = (async () => {
      if (!(await this.deps.hasWatch?.(owner).catch(() => false))) return;
      if (!(await this.open(owner))) return; // (paused: no new watch versions either)
      const since = this.now() - DAY_MS;
      const done = (this.backfilled.get(owner) ?? []).filter((at) => at > since);
      for (const g of await this.all(owner)) {
        if (done.length >= WATCH_BACKFILL_PER_DAY) break;
        // Never tried, or failed over a day ago (a restart, a model hiccup): try (again).
        const retry =
          g.watch?.status === "failed" &&
          !g.watch.lua &&
          this.now() - Date.parse(g.watch.failedAt ?? g.updatedAt) > DAY_MS;
        if (!g.parts || g.status === "building" || (g.watch && !retry)) continue;
        done.push(this.now());
        this.backfilled.set(owner, done);
        await this.makeWatch(owner, g.id);
      }
    })()
      .catch((error) => backgroundFailure("watch versions of older gadgets", error))
      .finally(() => this.backfills.delete(owner));
    this.backfills.set(owner, job);
  }
  /** The watch's Gadgets list: the newest first, as many as the watch keeps. */
  async watchList(owner: string): Promise<WatchListItem[]> {
    if (!(await this.open(owner))) return [];
    const all = (await this.all(owner)).filter((g) => g.parts).slice(0, WATCH_LIST_MAX);
    return all.map((g) => ({
      id: watchId(g.id),
      t: watchTitle(g.title),
      c: watchColour(g.color),
      v: g.watch?.lua ? watchNumber(g.watch) : 0,
      s: g.watch?.lua ? "r" : g.watch?.status === "building" ? "m" : !g.watch ? "q" : "p",
    }));
  }
  /** One part of a gadget's watch program (the watch asks for them one at a time), or undefined when that version is gone. */
  async watchPart(owner: string, wid: string, version: number, part: number) {
    const gadget = (await this.db.list<Gadget>(owner, KIND)).find((g) => watchId(g.id) === wid);
    if (!gadget?.watch?.lua || watchNumber(gadget.watch) !== version) return undefined;
    const parts = watchParts(gadget.watch.lua);
    if (part < 0 || part >= parts.length) return undefined;
    return { hex: parts[part], of: parts.length };
  }
  /** The watch says a gadget stopped working on it: kept with that version, so the app can say so and Neddy can fix it. */
  async watchStopped(owner: string, wid: string, version: number, what: string) {
    const gadget = (await this.db.list<Gadget>(owner, KIND)).find((g) => watchId(g.id) === wid);
    if (!gadget?.watch?.lua || watchNumber(gadget.watch) !== version) return;
    await this.patch(owner, gadget.id, {
      watch: {
        ...gadget.watch,
        stopped: what.slice(0, 200),
        stoppedAt: new Date(this.now()).toISOString(),
      },
    });
  }
  /** The gadget that stopped on the watch in the last few minutes, if any: what "fix it" means on a call from the watch. */
  async justStopped(owner: string) {
    let best: { id: string; title: string; what: string; at: number } | undefined;
    for (const g of await this.db.list<Gadget>(owner, KIND)) {
      const w = g.watch;
      if (!w?.stopped || !w.stoppedAt) continue;
      const at = Date.parse(w.stoppedAt);
      if (this.now() - at > JUST_STOPPED_MS || (best && best.at >= at)) continue;
      best = { id: g.id, title: g.title, what: w.stopped, at };
    }
    return best;
  }
  /**
   * Make only the watch version again (it stopped on the watch, or never worked there), from the phone version as it is, told what
   * went wrong. The phone version isn't touched and it doesn't count toward the day's gadgets; a few a day.
   */
  async fixWatch(owner: string, id: string, what = "") {
    if (!(await this.open(owner))) return { reason: "paused" as const };
    const gadget = await this.find(owner, id);
    if (!gadget.parts) return { reason: "not-ready" as const };
    if (!(await this.deps.hasWatch?.(owner).catch(() => false)))
      return { reason: "no-watch" as const };
    if (gadget.watch?.status === "building" || this.watchRunning.has(id))
      return { reason: "already" as const };
    // (the fetch number is version * 100 + fixes: 99 fixes of one phone version is the most before it would reach the next)
    if ((gadget.watch?.version === gadget.version ? (gadget.watch.fix ?? 0) : 0) >= 99)
      return { reason: "watch-limit" as const };
    // A few a day, over any 24 hours (like the gadget limit), never by a calendar day.
    const since = this.now() - DAY_MS;
    const kept = await this.db.get<{ id: string; at: number[] }>(
      owner,
      "gadget-watch-fixes",
      "recent",
    );
    const recent = (kept?.at ?? []).filter((at) => at > since);
    if (recent.length >= WATCH_FIXES_PER_DAY) return { reason: "watch-limit" as const };
    await this.db.put(owner, "gadget-watch-fixes", { id: "recent", at: [...recent, this.now()] });
    if (what.trim() && !gadget.watch?.stopped)
      await this.patch(owner, id, {
        watch: {
          ...(gadget.watch ?? { version: 0, status: "failed" }),
          stopped: what.slice(0, 200),
        },
      });
    const key = `watch:${id}`;
    const run = this.makeWatch(owner, id, true)
      .catch((error) => backgroundFailure("a watch fix", error))
      .finally(() => this.running.delete(key));
    this.running.set(key, run);
    return { started: true as const, title: gadget.title };
  }
  /** "Magic 8-Ball", or "Magic 8-Ball 2" when they already have one, so a spoken name finds one gadget. */
  private async uniqueTitle(owner: string, title: string, id?: string) {
    const taken = new Set(
      (await this.db.list<Gadget>(owner, KIND))
        .filter((g) => g.id !== id)
        .map((g) => g.title.toLowerCase()),
    );
    if (!taken.has(title.toLowerCase())) return title;
    for (let n = 2; n < 100; n++)
      if (!taken.has(`${title} ${n}`.toLowerCase())) return `${title} ${n}`;
    return title;
  }

  async remove(owner: string, id: string) {
    await this.find(owner, id);
    await this.unshare(owner, id);
    await this.db.remove(owner, KIND, id);
    this.watchChanged(owner);
    return { ok: true };
  }
  /** The gadget's share link, made once and kept until turned off. */
  async share(owner: string, id: string, restore?: string) {
    const gadget = await this.find(owner, id);
    if (!gadget.parts) throw new AppError("It can be shared once it’s finished.", 409);
    const own = (await this.db.list<OwnLink>(owner, LINKS)).find((l) => l.gadgetId === id);
    if (own) return { url: own.url, title: gadget.title };
    // Undo after Stop sharing: the same link again, so whoever has it can play again. Only a link
    // this gadget had (its own address, a well-formed code) is taken back.
    const base = `${this.deps.publicUrl.replace(/\/$/, "")}/g/`;
    const kept = restore?.startsWith(base) ? restore.slice(base.length) : undefined;
    const reused =
      kept &&
      /^[\w-]{16,64}$/.test(kept) &&
      !(await this.db.get<GadgetShare>("system", SHARES, hash(kept)))
        ? kept
        : undefined;
    const token = reused ?? randomBytes(18).toString("base64url");
    const shareId = hash(token);
    const createdAt = new Date(this.now()).toISOString();
    await this.db.put<GadgetShare>("system", SHARES, {
      id: shareId,
      owner,
      gadgetId: id,
      createdAt,
    });
    const url = `${this.deps.publicUrl.replace(/\/$/, "")}/g/${token}`;
    await this.db.put<OwnLink>(owner, LINKS, { id: shareId, gadgetId: id, url, createdAt });
    return { url, title: gadget.title };
  }
  async link(owner: string, id: string) {
    return (await this.db.list<OwnLink>(owner, LINKS)).find((l) => l.gadgetId === id)?.url;
  }
  async unshare(owner: string, id: string) {
    for (const link of await this.db.list<OwnLink>(owner, LINKS))
      if (link.gadgetId === id) {
        await this.db.remove("system", SHARES, link.id);
        await this.db.remove(owner, LINKS, link.id);
      }
    return { ok: true };
  }
  /** What a share link opens, while it's on: always the latest version. */
  async opened(token: string) {
    const gone = new AppError(
      "This gadget’s link was turned off, or the gadget was deleted. Ask whoever sent it for a new one.",
      404,
    );
    if (!/^[\w-]{16,64}$/.test(token)) throw gone;
    const share = await this.db.get<GadgetShare>("system", SHARES, hash(token));
    if (!share) throw gone;
    const gadget = await this.db.get<Gadget>(share.owner, KIND, share.gadgetId);
    if (!gadget?.parts) throw gone;
    return gadget;
  }
  /** "Add to my Neddy": their own copy of a shared gadget, to play and change without touching the original. */
  async copy(owner: string, token: string) {
    const original = await this.opened(token);
    const mine = await this.all(owner);
    const twin = mine.find(
      (g) => g.copiedFrom === original.title && g.parts?.js === original.parts?.js,
    );
    if (twin) return { gadget: await this.view(owner, twin), already: true };
    if (mine.length >= MAX_GADGETS)
      throw new AppError(
        `You have ${MAX_GADGETS} gadgets, the most there can be. Delete one first.`,
        409,
      );
    const at = new Date(this.now()).toISOString();
    const copy: Gadget = {
      id: randomUUID(),
      title: await this.uniqueTitle(owner, original.title),
      ...(original.description ? { description: original.description } : {}),
      emoji: original.emoji,
      color: original.color,
      uses: original.uses,
      // Only the gadget is copied, never what its maker asked for (it can name their family).
      asks: [
        `A copy of “${original.title}”${original.description ? `: ${original.description}` : ""}`,
      ],
      ...(original.parts ? { parts: original.parts } : {}),
      version: 1,
      status: "ready",
      played: original.played,
      copiedFrom: original.title,
      // The watch program comes along when there is one (it's the same toy); a copy made before it existed gets one later.
      ...(original.watch?.lua && original.watch.version === original.version
        ? { watch: { lua: original.watch.lua, version: 1, status: "ready" as const, builtAt: at } }
        : {}),
      createdAt: at,
      updatedAt: at,
    };
    await this.db.put(owner, KIND, copy);
    this.watchChanged(owner);
    return { gadget: await this.view(owner, copy) };
  }
  /** Where "Add to my Neddy" sends someone from the play page. */
  addUrl(token: string) {
    return this.deps.appUrl
      ? `${this.deps.appUrl.replace(/\/$/, "")}/?gadget=${encodeURIComponent(token)}`
      : undefined;
  }
}

export const gadgetInstructions =
  ' GADGETS are small toys and tools you make from a sentence: a whoopee cushion, a Magic 8-Ball, a math quiz for a child, a snarky stopwatch, a coin flipper, a reaction game. When someone asks you to make, build or invent one ("make me a…", "can you make a game where…"), call make_gadget with their whole request in their own words (add anything they told you earlier that matters, like a child\'s name and age). If one choice would change it a lot and they haven\'t said, you may ask ONE quick, fun question first (one big blast or a ripping series?); otherwise make it straight away. It takes a minute or two: say so in a short, playful line and carry on. To change one ("make the fart wetter", "add a timer"), call make_gadget with its id as `of` and the change in `ask`. open_gadget shows one to play. When they say "gadget" (the Home tile puts "Make me a gadget: " in the message box), always use make_gadget, whatever it is. People with a Neddy watch also get a watch version of most gadgets a minute or two after they are ready (on the watch: the menu, then the sparkle); one that cannot be made stays phone only. When one does not work on the watch (it stopped there, or it plays on the phone only), call make_gadget with its id as `of`, watch_only true and what went wrong in `ask`: only the watch version is made again and the phone version stays as it is. On a call from the watch, a bare "fix it" right after a gadget stopped there means that gadget (the call says which one). Otherwise, useful tools and dashboards they did not call a gadget (a tip calculator, a trip planner) are mini apps (make_mini_app).';

const reasons: Record<string, string> = {
  "no-model": "Gadgets aren't switched on here yet.",
  paused:
    "Gadgets are paused for now while they're made more reliable, so you can't make or change one today. Say so plainly and offer to help another way.",
  "what-change": "There's no change waiting to be tried again. Ask what they'd like changed.",
  thin: "Ask them what the gadget should be or do.",
  gone: "That gadget was deleted. Offer to make it again.",
  busy: "Two gadgets are already being made. Tell them this one can start once one is done, in a minute or two.",
  full: `They have ${MAX_GADGETS} gadgets, the most there can be. They can delete one from Home › Gadgets first.`,
  limit: `${GADGET_BUILDS_PER_DAY} gadgets or changes in any 24 hours is the most, because each one uses a stronger AI model. One frees up 24 hours after the oldest of them was started.`,
  "not-ready":
    "That gadget isn't ready on the phone yet, so there's nothing to make a watch version from. Say so.",
  "no-watch": "They have no Neddy watch paired, so there's no watch version to make.",
  already:
    "Its watch version is already being made. It reaches the watch a minute or two after it's done.",
  "watch-limit": `A watch version can be made again ${WATCH_FIXES_PER_DAY} times in any 24 hours, and those are used up. One frees up 24 hours after the oldest of them.`,
  "busy-server":
    "Lots of gadgets are being made across the whole service today, so this one has to wait. Tell them to try again later today.",
};

/** Tools for the chat (and calls through it). Background jobs never get make_gadget: it spends money. */
/** Deletes asked about and waiting for the person's own yes, by confirmId. */
const askedToDelete = new Map<string, { id: string; owner: string; after?: string; at: number }>();

/** What a call from the watch hears about playing a gadget there: true for its watch version's state. */
function onTheWatch(found: GadgetView) {
  if (found.watch?.state === "ready")
    return "It's on the watch: press the big button (PWR on the 2.06), tap the sparkle, then tap it.";
  if (!found.watch || found.watch.state === "building")
    return "Its watch version isn't ready yet. It plays in the app now, on Home under Gadgets.";
  return "This one plays on the phone only for now, in the app on Home under Gadgets.";
}
export function gadgetToolSpecs(
  gadgets: Gadgets,
  owner: string,
  options: {
    device?: boolean;
    /** A live call's hand-over: the words in it are the voice's, so nothing is deleted from one. */
    call?: boolean;
    /** The person's latest message in this chat: its id and words. */
    latest?: () => { id?: string; words: string };
  } = {},
) {
  // On a call from the watch there's no card and nothing to play on: it waits in the app.
  const where = options.device
    ? "It plays on the watch too once its watch version is ready, a few minutes from now: the big button (PWR on the 2.06), then the sparkle. It's also in the app, on Home under Gadgets."
    : "";
  const card = (g: GadgetView) => ({
    id: g.id,
    title: g.title,
    ...(g.description ? { description: g.description } : {}),
    emoji: g.emoji,
    color: g.color,
    status: g.status,
    ready: g.ready,
    ...(g.stage ? { stage: g.stage } : {}),
    ...(g.change ? { change: g.change } : {}),
    ...(g.error ? { error: g.error } : {}),
    uses: g.uses,
    // Its watch version, so "fix the one that stopped on my watch" finds it (and its last words there).
    ...(g.watch ? { watch: g.watch } : {}),
  });
  return [
    {
      name: "make_gadget",
      description:
        "Make a gadget (a small toy or tool for the phone: a whoopee cushion, Magic 8-Ball, math quiz, snarky stopwatch, game) from the person's request, or change one (pass its id as `of` and the change as `ask`). To try one that didn't get made again, pass its id as `of` with ask “try again”: it's made again from what was first asked. It's built on a stronger model, checked and usually tried out, in a minute or two; a card shows it being made and then a Play button. ask: the person's request in their own words plus anything relevant they said before (names, ages, what it should sound like).",
      parameters: z.object({
        ask: z.string().min(1).max(MAX_ASK).describe("What they want, in their words"),
        name: z
          .string()
          .max(60)
          .optional()
          .describe("A short working name, e.g. 'Whoopee cushion'"),
        of: z.string().max(60).optional().describe("To change a gadget: its id"),
        watch_only: z
          .boolean()
          .optional()
          .describe(
            "With `of`: make only its watch version again (it stopped on the watch, or plays on the phone only there); the phone version is left as it is",
          ),
      }),
      execute: async (input: { ask: string; name?: string; of?: string; watch_only?: boolean }) => {
        if (input.watch_only && input.of) {
          const fixed = await gadgets
            .fixWatch(owner, input.of, input.ask)
            .catch(() => ({ reason: "gone" as const }));
          if ("reason" in fixed)
            return {
              started: false,
              message: reasons[fixed.reason as string] ?? "It couldn't start.",
            };
          return {
            started: true,
            message: `Making ${fixed.title}'s watch version again, from what went wrong; the phone version stays as it is. It takes a minute or two and reaches the watch the next time it's connected (until then the older one is there). Say so in a short line.`,
          };
        }
        const started = await gadgets.start(owner, input);
        if ("reason" in started)
          return {
            started: false,
            message: reasons[started.reason as string] ?? "It couldn't start.",
          };
        // People with a watch get it there too (a watch version is made after the phone's): say so only when true.
        const onWatch = await gadgets.hasWatch(owner);
        const watchLine =
          onWatch && !options.device
            ? " A watch version is made right after, a minute or two later, and reaches the watch the next time it's connected (menu, then the sparkle). Mention it in a few words."
            : "";
        return {
          started: true,
          gadget: card(started.gadget),
          message: started.already
            ? `It's already being made${options.device ? `. ${where}` : "; the card shows how it's going"}.`
            : `Started. It takes a minute or two${input.of ? "; the old version still plays until the change is in" : ""}. Say so in a short, fun line, then carry on${options.device ? `. ${where}` : "; the card turns into a Play button when it's ready."}${watchLine}`,
        };
      },
    },
    {
      name: "open_gadget",
      description:
        "Shows one of their gadgets to play (by id or by name, e.g. 'magic 8 ball'), or how one being made is going. The card has a Play button.",
      parameters: z.object({
        id: z.string().max(60).optional(),
        name: z.string().max(80).optional(),
      }),
      execute: async ({ id, name }: { id?: string; name?: string }) => {
        const found = id
          ? await gadgets.get(owner, id).catch(() => undefined)
          : name
            ? await gadgets
                .named(owner, name)
                .then((g) => (g ? gadgets.get(owner, g.id) : undefined))
            : undefined;
        if (!found) {
          const all = await gadgets.list(owner);
          return {
            found: false,
            message: all.length
              ? `No gadget by that name. They have: ${all.map((g) => g.title).join(", ")}.`
              : "They have no gadgets yet. Offer to make one.",
          };
        }
        return {
          found: true,
          gadget: card(found),
          message:
            found.status === "building"
              ? `Still being made (${found.stage ?? "working"}). Say so briefly.`
              : found.status === "failed"
                ? `It didn't get made. ${found.error ?? ""} Offer to try again.`
                : `${options.device ? onTheWatch(found) : "It's ready to play."}${found.error ? ` The last change didn't go in. ${found.error} The earlier version still plays.` : ""}`,
        };
      },
    },
    {
      name: "list_gadgets",
      description:
        "Their gadgets, newest first, with ids and whether each is ready or still being made.",
      parameters: z.object({}),
      execute: async () => ({ gadgets: (await gadgets.list(owner)).map(card) }),
    },
    {
      name: "share_gadget",
      description:
        "A link to one of their gadgets that anyone can play in a browser, and that someone with Neddy can add to their own gadgets. It keeps working until they turn it off, and always shows the latest version. Only when they ask to share it.",
      parameters: z.object({ id: z.string().max(60) }),
      execute: async ({ id }: { id: string }) => {
        const shared = await gadgets.share(owner, id);
        // On a call or from the watch the link is never handed to the voice: it would read it out.
        if (options.call || options.device)
          return {
            title: shared.title,
            message:
              "The link is made. Say it's in the gadget in the app, under Share the link, ready to send. Anyone with it can play this gadget (not their other gadgets or anything else) and sees later changes; Stop sharing turns it off.",
          };
        return {
          ...shared,
          message:
            "Give them the link. Anyone with it can play this gadget (not their other gadgets or anything else), and it shows later changes too. They can turn it off with Stop sharing in the gadget, or by asking you.",
        };
      },
    },
    {
      name: "unshare_gadget",
      description: "Turns off a gadget's share link, so it stops working for everyone who has it.",
      parameters: z.object({ id: z.string().max(60) }),
      execute: async ({ id }: { id: string }) => ({
        ...(await gadgets.unshare(owner, id)),
        message: "The link is off.",
      }),
    },
    {
      name: "delete_gadget",
      description:
        "Deletes one of their gadgets for good (its share link stops too). First call with only `id`: it returns a confirmId and a line to say; nothing is deleted. Ask it, wait for their answer, then call again with the confirmId. It goes through only when their own next message clearly says yes; never decide for them.",
      parameters: z.object({ id: z.string().max(60), confirmId: z.string().max(80).optional() }),
      execute: async ({ id, confirmId }: { id: string; confirmId?: string }) => {
        const gadget = await gadgets.get(owner, id);
        if (options.call)
          return {
            deleted: false,
            message: `Deleting is done in the app: say they can open ${gadget.title} and tap Delete gadget.`,
          };
        for (const [key, ask] of askedToDelete)
          if (Date.now() - ask.at > 10 * 60_000) askedToDelete.delete(key);
        const asked = confirmId ? askedToDelete.get(confirmId) : undefined;
        if (!asked || asked.id !== id || asked.owner !== owner) {
          const key = randomUUID();
          askedToDelete.set(key, { id, owner, after: options.latest?.().id, at: Date.now() });
          return {
            confirmId: key,
            say: `Delete ${gadget.title} for good?`,
            message: "Ask exactly that and wait for their answer.",
          };
        }
        const latest = options.latest?.();
        if (!latest || latest.id === asked.after)
          return { deleted: false, message: "Wait for their answer to the question first." };
        const words = latest.words;
        if (saysHedge(words) || saysNo(words) || !saysYes(words)) {
          askedToDelete.delete(confirmId as string);
          return {
            deleted: false,
            message: `Not deleted: that wasn't a clear yes. ${gadget.title} stays.`,
          };
        }
        askedToDelete.delete(confirmId as string);
        await gadgets.remove(owner, id);
        return { deleted: true, message: `${gadget.title} is deleted.` };
      },
    },
  ];
}
