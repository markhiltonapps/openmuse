import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { plainForDevice } from "../../../packages/domain/src/device-card.ts";
import type { Store } from "./db.ts";
import { localInstant, nextRun } from "./engine/routines.ts";
import { AppError } from "./errors.ts";

/**
 * Alarms (owner, 2026-12-09): "wake me up at 6:30", "an alarm every weekday at 7". On a Neddy watch an alarm really rings: the watch
 * keeps its own list and rings from its own clock, even with its Wi-Fi off or in deep rest. Anywhere else it can only be a
 * notification on the phone (a web app can't set phone alarms, and a notification doesn't ring through silent mode) until wake-up
 * calls are added. Someone with a watch is asked once where alarms ring; their answer becomes the default and each alarm can say
 * otherwise ("ring my phone").
 */
export type AlarmRing = "watch" | "phone";
export interface Alarm {
  id: string;
  /** Local wall-clock time, HH:MM (24-hour). */
  time: string;
  /** Days it repeats on (0 = Sunday); empty = once. */
  days: number[];
  /** The day of a one-off alarm (YYYY-MM-DD, local). */
  date?: string;
  label?: string;
  ring: AlarmRing;
  timeZone: string;
  /** When it next rings. */
  nextAt: string;
  on: boolean;
  createdAt: string;
  rangAt?: string;
  /** Cancelled (kept a day so Undo can bring it back). */
  deletedAt?: string;
}
interface AlarmPrefs {
  id: "ring";
  ring: AlarmRing;
}

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const DAY_WORDS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MAX_ALARMS = 20;
/** What a watch can hold (its memory keeps the first ones, soonest first). */
const MAX_ON_WATCH = 10;
/** One-off alarms that have rung stay listed this long. */
const KEEP_DONE = 24 * 60 * 60 * 1000;

const time = z
  .string()
  .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use the 24-hour local time, HH:MM")
  .transform((value) => value.padStart(5, "0"));
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the local date as YYYY-MM-DD")
  .optional();
const days = z.array(z.enum(DAY_NAMES)).max(7).optional();
export const alarmToolSchema = z.object({
  do: z.enum(["set", "list", "change", "cancel", "restore", "usual"]),
  time: time
    .optional()
    .describe("set/change: the local time it rings, 24-hour HH:MM (6:30 AM is 06:30)"),
  date: day.describe(
    "set/change: the local day of a one-off alarm (YYYY-MM-DD). Leave out for the next time that clock time comes round",
  ),
  days: days.describe(
    "set/change: the days it repeats on (mon…sun); weekdays = mon-fri. Leave out for a one-off alarm; [] makes it a one-off",
  ),
  label: z
    .string()
    .trim()
    .max(60)
    .optional()
    .describe("set/change: a few words shown with it (“Gym”, “Take the pills”)"),
  ring: z
    .enum(["watch", "phone"])
    .optional()
    .describe(
      "set/change: where it rings: their Neddy watch (a real alarm) or their phone (only a notification). Leave out to use their usual choice. usual: their new usual place (“always use my phone”)",
    ),
  on: z.boolean().optional().describe("change: false pauses it, true turns it back on"),
  id: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("change/cancel/restore: the alarm's id (from list, or the cancel just made)"),
});
export type AlarmToolInput = z.infer<typeof alarmToolSchema>;

/** The watch's own copy: short keys, plain text (the watch's fonts are ASCII). */
export interface WatchAlarm {
  i: string;
  h: number;
  m: number;
  /** Days as bits (1 = Sunday … 64 = Saturday); 0 = once, at `at`. */
  d: number;
  /** A one-off's moment (UTC seconds). */
  at?: number;
  l?: string;
}

export class Alarms {
  private changed?: (owner: string) => void;
  /** The alarm ids a watch of theirs last said it saved (alarms.ok), and whether one is online now. */
  private readonly onWatch = new Map<string, Set<string>>();
  private online?: (owner: string) => boolean;
  /** A watch said which alarms it now keeps. */
  watchHas(owner: string, ids: string[]) {
    this.onWatch.set(owner, new Set(ids));
    void this.db.put(owner, "alarm-prefs", { id: "on-watch", ids }).catch(() => undefined); // (kept through a restart of the server)
  }
  private async loadOnWatch(owner: string) {
    if (this.onWatch.has(owner)) return;
    const saved = await this.db.get<{ id: string; ids: string[] }>(
      owner,
      "alarm-prefs",
      "on-watch",
    );
    if (saved && !this.onWatch.has(owner)) this.onWatch.set(owner, new Set(saved.ids));
  }
  onlineCheck(hook: (owner: string) => boolean) {
    this.online = hook;
  }
  private short(id: string) {
    return id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12);
  }
  constructor(
    private readonly db: Store,
    private readonly timeZone: (owner: string) => Promise<string>,
    /** How many watches the person has paired. */
    private readonly watches: (owner: string) => Promise<number>,
    private readonly notify: (
      owner: string,
      alarm: { id: string; title: string; body: string; key: string },
    ) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}
  /** Told whenever someone's alarms change, so their watches get the new list. */
  onChange(hook: (owner: string) => void) {
    this.changed = hook;
  }

  /** "6:30 AM" */
  private clock(alarm: Pick<Alarm, "time">) {
    const [h = 0, m = 0] = alarm.time.split(":").map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }
  private repeats(alarm: Pick<Alarm, "days">) {
    const set = [...alarm.days].sort();
    if (!set.length) return "once";
    if (set.length === 7) return "every day";
    if (set.join() === "1,2,3,4,5") return "every weekday";
    if (set.join() === "0,6") return "every weekend";
    return `every ${set.map((d) => DAY_WORDS[d]).join(", ")}`;
  }
  private when(alarm: Alarm) {
    return new Date(alarm.nextAt).toLocaleString("en-US", {
      timeZone: alarm.timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  /** "Thu, Dec 10" */
  private day(at: string, timeZone: string) {
    return new Date(at).toLocaleDateString("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }
  private view(alarm: Alarm) {
    return {
      id: alarm.id,
      time: this.clock(alarm),
      repeats: this.repeats(alarm),
      ...(alarm.label ? { label: alarm.label } : {}),
      ring: alarm.ring,
      on: alarm.on,
      ...(alarm.on ? { next: this.when(alarm) } : {}),
      ...(!alarm.on && alarm.rangAt ? { rang: this.day(alarm.rangAt, alarm.timeZone) } : {}),
      ...(alarm.ring === "watch" && alarm.on ? { onWatch: this.isOnWatch(alarm) } : {}),
    };
  }
  /** False until a watch has said it saved this alarm (since the server started: unknown counts as not yet). */
  private isOnWatch(alarm: Alarm) {
    return this.onWatch.get(this.ownerOf.get(alarm.id) ?? "")?.has(this.short(alarm.id)) ?? false;
  }
  private readonly ownerOf = new Map<string, string>();
  private live(owner: string, all: Alarm[]) {
    for (const alarm of all) this.ownerOf.set(alarm.id, owner);
    return all.filter((alarm) => !alarm.deletedAt);
  }
  /** The next time it rings, strictly after now. */
  private next(alarm: Pick<Alarm, "time" | "days" | "date" | "timeZone">) {
    const now = this.now();
    if (alarm.days.length) return nextRun({ ...alarm, date: undefined }, now);
    if (alarm.date)
      return new Date(localInstant(`${alarm.date}T${alarm.time}`, alarm.timeZone)).toISOString();
    // No day given: today if that time is still ahead, else tomorrow.
    return nextRun({ ...alarm, days: [0, 1, 2, 3, 4, 5, 6], date: undefined }, now);
  }
  private async prefs(owner: string) {
    return (await this.db.get<AlarmPrefs>(owner, "alarm-prefs", "ring"))?.ring;
  }

  async set(owner: string, input: AlarmToolInput, key?: string) {
    if (!input.time) throw new AppError("Say what time the alarm is for", 422);
    const all = this.live(owner, await this.db.list<Alarm>(owner, "alarms"));
    if (all.filter((alarm) => alarm.on).length >= MAX_ALARMS)
      throw new AppError("That's 20 alarms already; cancel some before adding more", 409);
    const watches = await this.watches(owner);
    const usual = await this.prefs(owner);
    let ring = input.ring ?? usual ?? (watches ? undefined : "phone");
    if (!ring)
      return {
        needsChoice: true,
        message:
          "They have a Neddy watch and haven't said where alarms should ring. Ask them once: on the watch (a real alarm: it rings, they tap to snooze and hold to stop, even with its Wi-Fi off) or on their phone (only a notification, which won't ring through silent mode). Then set it again with ring. Their answer becomes the usual place.",
      };
    if (ring === "watch" && !watches) ring = "phone";
    let note = "";
    if (input.ring && !usual && watches) {
      await this.db.put<AlarmPrefs>(owner, "alarm-prefs", { id: "ring", ring: input.ring });
      note = ` From now on their alarms ring on the ${input.ring} unless they say otherwise.`;
    }
    const timeZone = await this.timeZone(owner);
    const base = {
      time: input.time,
      days: (input.days ?? []).map((d) => DAY_NAMES.indexOf(d)),
      ...(input.date && !(input.days ?? []).length ? { date: input.date } : {}),
      timeZone,
    };
    const nextAt = this.next(base);
    if (Date.parse(nextAt) < this.now() - 60_000)
      throw new AppError("That time has already passed; choose a time in the future", 422);
    // A one-off keeps its day, so it stays on that local day if they travel.
    if (!base.days.length && !("date" in base))
      Object.assign(base, { date: this.localDate(nextAt, timeZone) });
    const alarm: Alarm = {
      id: key
        ? createHash("sha256").update(`alarm:${key}`).digest("hex").slice(0, 32)
        : randomUUID(),
      ...base,
      ...(input.label ? { label: input.label } : {}),
      ring,
      nextAt,
      on: true,
      createdAt: new Date(this.now()).toISOString(),
    };
    const saved = (await this.db.insertIfAbsent(owner, "alarms", alarm)) ?? alarm;
    this.ownerOf.set(saved.id, owner);
    this.changed?.(owner);
    const noWatch =
      input.ring === "watch" && saved.ring === "phone"
        ? " They have no Neddy watch paired, so it can only be on the phone."
        : "";
    return { alarm: this.view(saved), message: `${this.say(owner, saved)}${noWatch}${note}` };
  }
  /** "2026-12-10" in their zone. */
  private localDate(at: string, timeZone: string) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(at));
  }
  /** What the agent tells them, including the honest limits of where it rings. */
  private say(owner: string, alarm: Alarm) {
    const what = `${alarm.label ? `“${alarm.label}” ` : ""}${this.clock(alarm)}, ${this.repeats(alarm)}, next ${this.when(alarm)}`;
    const reach = this.online?.(owner)
      ? "Their watch is connected, so it gets it within seconds."
      : "Their watch isn't connected right now (it's asleep with its Wi-Fi off, or away from Wi-Fi), so it gets this alarm only the next time it's awake and connected: tell them to press a button on the watch (and give it a few seconds) before they rely on it. Until then the Reminders list shows “Waiting for your watch”.";
    return alarm.ring === "watch"
      ? `Alarm set on their watch: ${what}. ${reach} The watch rings it from its own clock, even with its Wi-Fi off; they tap the screen or press the big button to snooze it for 9 minutes, and hold a finger on the screen (or hold the small button) for about a second and a half to stop it. It can't ring if the watch is switched off or its battery is flat.`
      : `Alarm set on their phone: ${what}. Tell them plainly that on a phone it's a notification, not a ringing alarm (and only if notifications are on for Neddy): it won't sound through silent mode or Do Not Disturb, so don't rely on it to wake them. Ringing wake-up calls aren't available yet.`;
  }
  async list(owner: string) {
    await this.loadOnWatch(owner);
    const all = this.live(owner, await this.db.list<Alarm>(owner, "alarms")).sort((a, b) =>
      a.on === b.on ? a.nextAt.localeCompare(b.nextAt) : a.on ? -1 : 1,
    );
    // The watch keeps the 10 soonest: any after those wait for earlier ones to pass (pressing its button won't help).
    const sent = new Set((await this.forWatch(owner)).map((alarm) => alarm.i));
    return {
      alarms: all.map((alarm) => ({
        ...this.view(alarm),
        ...(alarm.ring === "watch" && alarm.on && !sent.has(this.short(alarm.id))
          ? { heldBack: true }
          : {}),
      })),
      usualRing: (await this.prefs(owner)) ?? null,
      message: all.length
        ? `They have ${all.length} alarm${all.length === 1 ? "" : "s"}.`
        : "They have no alarms.",
    };
  }
  async change(owner: string, input: AlarmToolInput) {
    if (!input.id) throw new AppError("Which alarm? List them first to get its id", 422);
    const current = await this.db.get<Alarm>(owner, "alarms", input.id);
    if (!current || current.deletedAt) throw new AppError("Alarm not found", 404);
    const watches = await this.watches(owner);
    const days = input.days ? input.days.map((d) => DAY_NAMES.indexOf(d)) : current.days;
    const next: Alarm = {
      ...current,
      ...(input.time ? { time: input.time } : {}),
      days,
      ...(input.label !== undefined ? { label: input.label || undefined } : {}),
      ...(input.ring ? { ring: input.ring === "watch" && !watches ? "phone" : input.ring } : {}),
      ...(input.on !== undefined ? { on: input.on } : {}),
    };
    if (days.length) delete next.date;
    else if (input.date) next.date = input.date;
    else if (input.time || input.days) delete next.date;
    if (next.on) {
      next.timeZone = await this.timeZone(owner);
      next.nextAt = this.next(next);
      if (Date.parse(next.nextAt) < this.now() - 60_000)
        throw new AppError("That time has already passed; choose a time in the future", 422);
    }
    const saved = await this.db.put(owner, "alarms", next);
    this.changed?.(owner);
    return {
      alarm: this.view(saved),
      message: saved.on
        ? `Alarm changed. ${this.say(owner, saved).replace(/^Alarm set /, "It's now ")}`
        : "Alarm paused.",
    };
  }
  /** Cancels it, kept for a day so Undo (in the app, or “undo that”) can bring it back. */
  async cancel(owner: string, id?: string) {
    const current = id ? await this.db.get<Alarm>(owner, "alarms", id) : null;
    if (!current || current.deletedAt) throw new AppError("Alarm not found", 404);
    await this.db.put(owner, "alarms", {
      ...current,
      deletedAt: new Date(this.now()).toISOString(),
    });
    this.changed?.(owner);
    return {
      ok: true,
      message: "Alarm cancelled. It can be brought back for a day (“undo that”).",
    };
  }
  async restore(owner: string, id: string) {
    const current = await this.db.get<Alarm>(owner, "alarms", id);
    if (!current?.deletedAt) throw new AppError("Alarm not found", 404);
    const { deletedAt: _gone, ...rest } = current;
    const back: Alarm = { ...rest, timeZone: await this.timeZone(owner) };
    if (back.on) {
      back.nextAt = this.next(back);
      if (!back.days.length && Date.parse(back.nextAt) < this.now()) back.on = false;
    }
    const saved = await this.db.put(owner, "alarms", back);
    this.changed?.(owner);
    return {
      alarm: this.view(saved),
      message: saved.on
        ? "Alarm brought back."
        : "Alarm brought back, but its time has passed, so it's paused. Ask them for a new time.",
    };
  }
  /** Where it rings by default: asked once of someone with a watch, then remembered. */
  async setUsual(owner: string, ring: AlarmRing) {
    await this.db.put<AlarmPrefs>(owner, "alarm-prefs", { id: "ring", ring });
  }

  /** The alarms their watch keeps and rings itself (soonest first). */
  async forWatch(owner: string): Promise<WatchAlarm[]> {
    const now = this.now();
    return this.live(owner, await this.db.list<Alarm>(owner, "alarms"))
      .filter(
        (alarm) =>
          alarm.ring === "watch" &&
          // A one-off that just came due stays on the watch's list for an hour: a watch whose clock is a little behind still rings
          // it (the watch never rings one twice).
          (alarm.on || (!alarm.days.length && now - Date.parse(alarm.nextAt) < 3_600_000)),
      )
      .sort((a, b) => a.nextAt.localeCompare(b.nextAt))
      .slice(0, MAX_ON_WATCH)
      .map((alarm) => {
        const [h = 0, m = 0] = alarm.time.split(":").map(Number);
        const label = alarm.label ? plainForDevice(alarm.label, 24) : "";
        return {
          i: this.short(alarm.id),
          h,
          m,
          d: alarm.days.reduce((bits, d) => bits | (1 << d), 0),
          ...(alarm.days.length ? {} : { at: Math.floor(Date.parse(alarm.nextAt) / 1000) }),
          ...(label ? { l: label } : {}),
        };
      });
  }

  /**
   * Run from the maintenance loop: a phone alarm's notification goes out once (claimed by compare-and-swap); a watch alarm rings on
   * the watch itself, so here it only moves on to its next time. One-offs that rang are cleared away after a day.
   */
  async deliverDue(skip: (owner: string) => Promise<boolean> = async () => false) {
    const now = this.now();
    const zones = new Map<string, string>();
    const moved = new Set<string>();
    for (const { owner, value: stored } of await this.db.scan<Alarm>("alarms")) {
      let value = stored;
      if (value.deletedAt) {
        if (now - Date.parse(value.deletedAt) > KEEP_DONE)
          await this.db.take(owner, "alarms", value.id);
        continue;
      }
      // Alarms follow them, as a phone's do: in a new time zone, 6:30 stays 6:30 where they are now (a one-off keeps its local day).
      if (value.on) {
        if (!zones.has(owner))
          zones.set(owner, await this.timeZone(owner).catch(() => value.timeZone));
        const zone = zones.get(owner) as string;
        if (zone !== value.timeZone) {
          const nextAt = this.next({ ...value, timeZone: zone });
          const followed = await this.db.compareAndSwap<Alarm>(
            owner,
            "alarms",
            value.id,
            { on: true, nextAt: value.nextAt },
            { timeZone: zone, nextAt },
          );
          if (followed) {
            value = { ...value, timeZone: zone, nextAt };
            moved.add(owner);
          }
        }
      }
      if (!value.on) {
        if (!value.days.length && value.rangAt && now - Date.parse(value.rangAt) > KEEP_DONE)
          await this.db.take(owner, "alarms", value.id);
        continue;
      }
      if (Date.parse(value.nextAt) > now || (await skip(owner))) continue;
      const patch: Partial<Alarm> = value.days.length
        ? { nextAt: nextRun(value, now), rangAt: new Date(now).toISOString() }
        : { on: false, rangAt: new Date(now).toISOString() };
      const claimed = await this.db.compareAndSwap<Alarm>(
        owner,
        "alarms",
        value.id,
        { on: true, nextAt: value.nextAt },
        patch,
      );
      if (!claimed) continue;
      if (value.ring === "phone") {
        const late = now - Date.parse(value.nextAt) > 15 * 60_000;
        await this.notify(owner, {
          id: value.id,
          title: late ? `Alarm for ${this.clock(value)} (sent late)` : "Alarm",
          body: value.label ? `${value.label}, ${this.clock(value)}` : `It's ${this.clock(value)}`,
          key: `alarm:${value.id}:${value.nextAt}`,
        });
      } else this.changed?.(owner);
    }
    for (const owner of moved) this.changed?.(owner);
  }
}

/** The chat's tool for alarms (calls hand over to it too). */
export function alarmToolSpecs(
  alarms: Alarms,
  owner: string,
  key: (name: string, args: unknown) => string,
) {
  return [
    {
      name: "manage_alarms",
      description:
        "Alarms that ring at a time: “wake me up at 6:30”, “set an alarm for 7 every weekday”, “what alarms do I have?”, “cancel my gym alarm” (restore brings one back for a day: “undo that”), “ring my phone instead”, “always use my phone” (usual). On their Neddy watch an alarm really rings (they tap to snooze, hold to stop), even with the watch's Wi-Fi off. On a phone it can only be a notification, which won't ring through silent mode: always say so. If they have a watch and haven't chosen where alarms ring, the tool says to ask them once. For “remind me to …” use set_reminder instead. Say the time back in plain words.",
      parameters: alarmToolSchema,
      execute: async (input: AlarmToolInput) => {
        if (input.do === "list") return alarms.list(owner);
        if (input.do === "cancel") return alarms.cancel(owner, input.id);
        if (input.do === "restore") return alarms.restore(owner, input.id ?? "");
        if (input.do === "usual") {
          if (!input.ring)
            return { error: "Say where their alarms should usually ring: watch or phone." };
          await alarms.setUsual(owner, input.ring);
          return {
            message: `From now on new alarms ring on their ${input.ring} unless they say otherwise. Alarms already set keep where they ring; change one with ring if they want.`,
          };
        }
        if (input.do === "change") return alarms.change(owner, input);
        return alarms.set(owner, input, key("alarm", input));
      },
    },
  ];
}
