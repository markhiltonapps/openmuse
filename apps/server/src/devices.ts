import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import { type WristNotices, wireId } from "./wrist-notices.ts";

/**
 * A small device the person talks to by holding a button (the watch-style board on a desk or a
 * wrist). It has no keyboard, so it shows a six-digit code and the person types that code into
 * the app; the device then collects its own long token once, and uses it (never the person's
 * sign-in) for everything after. Only a hash of a token is kept, so a copy of the database
 * can't speak as a device, and one tap in the app turns a device off for good.
 */
/** What a device's idle screen (clock, weather, next meeting) does; the person changes these by voice or chat. */
export interface DeviceSettings {
  /** Seconds of quiet before the idle screen shows; 0 = never. */
  idleAfter: number;
  /** Dim the screen after a minute of idle. */
  dim: boolean;
  /** Seconds of quiet before it dims; 0 = the usual (a minute after the idle screen comes on). Dimming is part of the idle screen, so it needs that on. */
  dimAfter: number;
  showWeather: boolean;
  showMeeting: boolean;
  /** A small battery level on the idle screen (when the device has a battery). */
  showBattery: boolean;
  /** How smoothly Neddy moves on the watch: saver (about 8 frames a second), normal (16) or smooth (up to 30). */
  animation: "saver" | "normal" | "smooth";
  /** What the home screen looks like: info (clock, weather, next meeting), analog (a dial with hands), neon (big glowing digits) or
   *  neddy (Neddy himself on a dial, his arms are the clock's hands). */
  face: "info" | "analog" | "neon" | "neddy";
  /** Raising the wrist brightens a screen that has dimmed (the watch reads its motion chip only while this is on). Off until the person asks for it. */
  raiseToWake: boolean;
  /** The round watch flips its picture to stay right side up when held upside down (never a quarter turn)
   * (it reads its motion chip only while the screen is lit, and starts upright each time the screen wakes). On by default. */
  autoRotate: boolean;
  /** How loud the watch's speaker is, 0 (silent) to 100. The firmware starts at 85 until it hears otherwise. */
  volume: number;
  /** Saves battery: the Wi-Fi radio sleeps between messages and the processor runs slower. Neddy's first word may come a moment later. */
  batterySaver: boolean;
  /** With the saver on and the screen dark for a minute, the watch turns its Wi-Fi off and sleeps; a button press, a double tap then a hold or a recording to send wakes it and it reconnects in a few seconds. Neddy can't reach it while it sleeps. */
  sleepWhenIdle: boolean;
  /** Deep rest: with sleep when idle on, after 20 minutes with the screen dark on battery every chip sleeps and only a press of either
   *  button wakes the watch (not a touch or a raise); it then takes a few seconds to start and reconnect. On by default. */
  deepRest: boolean;
  /** How bright the screen is when it is on, 10 to 100 percent (dimming then goes lower still). */
  brightness: number;
  /** Seconds of quiet before the screen goes dark by itself; 0 = never (the battery saver still darkens it 45 s after dimming). */
  screenOffAfter: number;
  /** The watch's accent colour (icons, numbers, switches). */
  accent: WatchAccent;
  /** What two quick presses of the watch's big button (PWR) do: start a recording (in the mode used last), talk hands-free, or nothing. */
  doublePress: "record" | "talk" | "none";
  /** Phone only: the watch keeps its Wi-Fi off and talks to Neddy through the linked Android phone (the Neddy watch link app).
   *  The watch refuses it (and turns it back off here) when no phone is linked. Recordings wait until it's off. Off by default. */
  phoneOnly: boolean;
  /** Heads-ups on the wrist: what Neddy tells them first (calendar heads-ups, time to leave, a receipt to add) also shows on this watch. On by default. */
  notices: boolean;
  /** A soft chime when a notice first arrives on this watch (never during a conversation or a recording). On by default. */
  noticeChime: boolean;
  /** A dark screen wakes only on a double tap (or a button press), so a pocket doesn't turn it on. On by default. */
  wakeDoubleTap: boolean;
  /** Neddy flies in on his jetpack when the watch is switched on or restarts (about 4½ seconds; a tap or a button press skips it), and
   * waves and flies off when it's turned off. On by default. */
  entrance: boolean;
  /** Neddy's low-battery moment: at 20% and again at 10% he knocks on the glass and points at a battery that needs filling. On by default. */
  batteryMoment: boolean;
  /** Neddy's charging moments: plugged in, he sits down with a cup of tea beside a filling battery; at 100% he jumps and cheers. On by default. */
  chargeMoment: boolean;
}
export const WATCH_ACCENTS = ["amber", "blue", "green", "pink"] as const;
export type WatchAccent = (typeof WATCH_ACCENTS)[number];
export const DOUBLE_PRESS = ["record", "talk", "none"] as const;
/** The kinds of recording a watch can make (its Record page): a voice note, an idea, a meeting, a dream. */
export const WATCH_RECORD_MODES = ["note", "idea", "meeting", "dream"] as const;
const RECORD_WORDS: Record<(typeof WATCH_RECORD_MODES)[number], string> = {
  note: "voice note",
  idea: "brain dump",
  meeting: "meeting",
  dream: "dream",
};
/** Something a watch is asked to do now, by voice or chat. */
export type WatchAction =
  | { do: "record"; mode: (typeof WATCH_RECORD_MODES)[number] }
  | { do: "screen_off" }
  | { do: "power_off" }
  | { do: "add_wifi" }
  | { do: "demo" }
  | { do: "tour" }
  | { do: "torch" }
  | { do: "torch_off" };
export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  idleAfter: 10,
  dim: true,
  dimAfter: 0,
  showWeather: true,
  showMeeting: true,
  showBattery: true,
  animation: "smooth",
  face: "info",
  raiseToWake: false,
  autoRotate: true,
  phoneOnly: false,
  volume: 85,
  batterySaver: true,
  sleepWhenIdle: true,
  deepRest: true,
  brightness: 100,
  screenOffAfter: 0,
  accent: "amber",
  doublePress: "record",
  notices: true,
  noticeChime: true,
  wakeDoubleTap: true,
  entrance: true,
  batteryMoment: true,
  chargeMoment: true,
};
export const settingsOf = (device: Pick<Device, "settings">): DeviceSettings => ({
  ...DEFAULT_DEVICE_SETTINGS,
  ...(device.settings ?? {}),
});

export interface Device {
  id: string;
  name: string;
  /** What it said it is ("Waveshare ESP32-S3 AMOLED 2.06"), for the person's list. */
  model: string;
  createdAt: string;
  lastSeenAt?: string;
  /** The firmware it last said it runs. */
  firmware?: string;
  settings?: Partial<DeviceSettings>;
}

/** A code on a device's screen, waiting for the person to type it in the app. */
interface Pairing {
  id: string;
  code: string;
  /** Hash of what the device polls with. */
  pollHash: string;
  model: string;
  expiresAt: string;
  /** Set when the person has entered the code. */
  claimed?: { owner: string; deviceId: string };
}
interface TokenRecord {
  id: string;
  owner: string;
  deviceId: string;
}

const PAIR_MINUTES = 10;
/** Most devices one person can have at once. */
export const MAX_DEVICES = 5;
const MAX_PENDING = 100;
const START_PER_HOUR = 12;
const WRONG_CODES = 8;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const TOKEN_PATTERN = /^dev_[\w-]{40,64}$/;

export const pairClaimSchema = z.object({
  // Said out loud the digits come one at a time ("4 8 2 9 1 3"): spaces and dashes are dropped.
  code: z
    .string()
    .trim()
    .transform((code) => code.replace(/[\s-]/g, ""))
    .refine((code) => /^\d{6}$/.test(code), "A code is six digits, like 482 913."),
  name: z.string().trim().min(1).max(40).optional(),
});

/** What a watch last told the server about itself (kept in memory, so it's as fresh as the last report). */
export interface DeviceStatus {
  at: number;
  battery: number | null;
  millivolts: number | null;
  charging: boolean;
  usb: boolean;
  wifiDbm: number | null;
  upSeconds: number;
  connects: number;
  saver: boolean;
  /** How much of its last Wi-Fi-off stretch the watch's processor really slept (percent), and how many times a sleep was refused. */
  napPct?: number | null;
  napRefused?: number | null;
  /** Deep rests since the watch's battery went in, and their minutes in all. */
  deepRests?: number | null;
  deepRestMinutes?: number | null;
  /** The last deep rest: how long it lasted (seconds) and what ended it. */
  lastRestSeconds?: number | null;
  lastRestWoke?: "small button" | "big button" | "alarm timer" | "other" | null;
  /** The watch's clock against Neddy's when Neddy's time arrived: the worst gap since it started, in seconds (+ = watch ahead). */
  clockSkew?: number | null;
  /** How many alarms the watch says it keeps. */
  alarmsOnWatch?: number | null;
  /** Talking through the phone's Bluetooth link (the Neddy watch link app) rather than Wi-Fi. */
  viaPhone?: boolean;
  /** A phone is linked to the watch (it talks through it when there's no Wi-Fi). */
  phoneLinked?: boolean;
}
/** A watch's last report in plain words, for the agent to say. */
export function describeStatus(status: DeviceStatus | undefined, now: number) {
  if (!status) return "no report yet (it sends one a few minutes after it connects)";
  const ago = Math.max(0, Math.round((now - status.at) / 60_000));
  const battery =
    status.battery === null
      ? "no battery is detected"
      : `battery ${status.battery}%${status.millivolts ? ` (${(status.millivolts / 1000).toFixed(2)} V)` : ""}, ${status.charging ? "charging" : status.usb ? "plugged in" : "running on the battery"}`;
  const wifi = status.viaPhone
    ? ", connected through the phone (Bluetooth to the Neddy watch link app, no Wi-Fi)"
    : status.wifiDbm === null
      ? ""
      : `, Wi-Fi ${status.wifiDbm} dBm${status.phoneLinked ? " (a phone is linked for when there's no Wi-Fi)" : ""}`;
  return `${battery}${wifi}, on for ${Math.round(status.upSeconds / 60)} minutes, connected ${status.connects} time${status.connects === 1 ? "" : "s"} since it started, battery saver ${status.saver ? "on" : "off"}${status.deepRests ? `, ${status.deepRests} deep rest${status.deepRests === 1 ? "" : "s"} (${status.deepRestMinutes ?? 0} minutes) since its battery went in` : ""}; reported ${ago === 0 ? "just now" : `${ago} minute${ago === 1 ? "" : "s"} ago`}`;
}

/** A watch's saved Wi-Fi (names only) and forgetting one, from the bridge that holds its connection. */
export interface WatchWifiHook {
  list(deviceId: string): { networks: string[]; inUse: string | null } | null;
  /** Whether the watch is connected now. */
  connected(deviceId: string): boolean;
  forget(
    deviceId: string,
    name: string,
  ): Promise<{ status: "saved" | "offline" | "no_answer" | "refused" | "not_found" }>;
}

export class Devices {
  /** Calls to start a pairing per address, and wrong codes per person, in the last while. */
  private readonly starts = new Map<string, number[]>();
  private readonly wrong = new Map<string, number[]>();
  private readonly seen = new Map<string, number>();
  private readonly statuses = new Map<string, DeviceStatus>();
  private readonly removedHooks: ((deviceId: string) => void)[] = [];
  private readonly settingsHooks: ((deviceId: string) => void)[] = [];
  private actionHook?: (deviceId: string, action: WatchAction) => boolean;
  private wifiHook?: WatchWifiHook;
  constructor(
    private readonly db: Store,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(map: Map<string, number[]>, key: string, windowMs: number) {
    const cutoff = this.now() - windowMs;
    const kept = (map.get(key) ?? []).filter((at) => at > cutoff);
    map.set(key, kept);
    return kept;
  }

  /** A device asks to be paired: a code to show, and a secret to ask about it with. */
  async start(model: string, from = "unknown") {
    const tries = this.recent(this.starts, from, 3_600_000);
    if (tries.length >= START_PER_HOUR)
      throw new AppError(
        "Too many codes were asked for just now. Wait a little and try again.",
        429,
      );
    tries.push(this.now());
    // Old codes fall away; the table stays small however often a device asks.
    const all = await this.db.list<Pairing>("system", "device-pairs");
    const live: Pairing[] = [];
    for (const pairing of all) {
      if (Date.parse(pairing.expiresAt) <= this.now())
        await this.db.remove("system", "device-pairs", pairing.id);
      else live.push(pairing);
    }
    if (live.length >= MAX_PENDING)
      throw new AppError("Lots of devices are pairing right now. Try again in a few minutes.", 503);
    const taken = new Set(live.map((pairing) => pairing.code));
    let code = "";
    do code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    while (taken.has(code));
    const pollToken = randomBytes(24).toString("base64url");
    const expiresAt = new Date(this.now() + PAIR_MINUTES * 60_000).toISOString();
    await this.db.put("system", "device-pairs", {
      id: randomUUID(),
      code,
      pollHash: hash(pollToken),
      model: model.slice(0, 60),
      expiresAt,
    } satisfies Pairing);
    return { code, pollToken, expiresAt, expiresInSeconds: PAIR_MINUTES * 60 };
  }

  /** The person typed the code shown on the device. */
  async claim(owner: string, input: z.infer<typeof pairClaimSchema>) {
    const pairing = (await this.db.list<Pairing>("system", "device-pairs")).find(
      (entry) => entry.code === input.code,
    );
    // The same person saying it twice (a double tap, the agent repeating the call) gets the same
    // device back, and it doesn't count as a wrong code.
    if (pairing?.claimed?.owner === owner) {
      const same = await this.db.get<Device>(owner, "devices", pairing.claimed.deviceId);
      if (same) return same;
    }
    const misses = this.recent(this.wrong, owner, PAIR_MINUTES * 60_000);
    if (misses.length >= WRONG_CODES)
      throw new AppError(
        "That hasn’t matched a few times in a row, so let’s pause for about ten minutes. Check the number on the device’s screen, then try again.",
        429,
      );
    const owned = await this.db.list<Device>(owner, "devices");
    if (owned.length >= MAX_DEVICES)
      throw new AppError(
        `You can pair up to ${MAX_DEVICES} devices. Remove one you don’t use first.`,
        409,
      );
    if (!pairing || Date.parse(pairing.expiresAt) <= this.now() || pairing.claimed) {
      misses.push(this.now());
      throw new AppError(
        "That code isn’t right, or it has run out (they last ten minutes). Check the number on the device’s screen, and if it has changed, use the new one.",
        404,
      );
    }
    // Two devices never share a name, so “remove the kitchen one” can be told apart.
    const taken = new Set(owned.map((device) => device.name.toLowerCase()));
    const wanted = input.name ?? "My device";
    let name = wanted;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${wanted} ${n}`;
    const device: Device = {
      id: randomUUID(),
      name,
      model: pairing.model,
      createdAt: new Date(this.now()).toISOString(),
    };
    await this.db.put(owner, "devices", device);
    await this.db.put("system", "device-pairs", {
      ...pairing,
      claimed: { owner, deviceId: device.id },
    });
    return device;
  }

  /**
   * The device asks whether its code was entered. Once it was, it's given a token, one time
   * only (a new one is made at that moment, so no token waits in the database).
   */
  async poll(pollToken: string) {
    if (!/^[\w-]{20,64}$/.test(pollToken))
      throw new AppError("That pairing isn’t known any more. Ask the device for a new code.", 404);
    const pairing = (await this.db.list<Pairing>("system", "device-pairs")).find(
      (entry) => entry.pollHash === hash(pollToken),
    );
    if (!pairing) return { status: "expired" as const };
    if (Date.parse(pairing.expiresAt) <= this.now() && !pairing.claimed) {
      await this.db.remove("system", "device-pairs", pairing.id);
      return { status: "expired" as const };
    }
    if (!pairing.claimed) return { status: "waiting" as const };
    const { owner, deviceId } = pairing.claimed;
    await this.db.remove("system", "device-pairs", pairing.id);
    const device = await this.db.get<Device>(owner, "devices", deviceId);
    // Removed in the app between the code and this: nothing to hand out.
    if (!device) return { status: "expired" as const };
    const token = `dev_${randomBytes(33).toString("base64url")}`;
    await this.db.put("system", "device-tokens", {
      id: hash(token),
      owner,
      deviceId,
    } satisfies TokenRecord);
    return { status: "paired" as const, token, name: device.name };
  }

  /** Who a device token belongs to, or nothing. */
  async authenticate(token: string | undefined) {
    if (!token || !TOKEN_PATTERN.test(token)) return null;
    const found = await this.db.get<TokenRecord>("system", "device-tokens", hash(token));
    if (!found) return null;
    const device = await this.db.get<Device>(found.owner, "devices", found.deviceId);
    return device ? { owner: found.owner, device } : null;
  }

  /** The watch's own report of its battery and link; the last one is kept. */
  setStatus(deviceId: string, status: Omit<DeviceStatus, "at">) {
    this.statuses.set(deviceId, { ...status, at: this.now() });
  }
  statusOf(deviceId: string) {
    return this.statuses.get(deviceId);
  }
  /** The watch's last report in words, aged by this service's own clock. */
  statusText(deviceId: string) {
    return describeStatus(this.statuses.get(deviceId), this.now());
  }
  /** Notes that a device connected (once a minute at most), and what firmware it runs. */
  async touch(owner: string, device: Device, firmware?: string) {
    const last = this.seen.get(device.id) ?? 0;
    if (this.now() - last < 60_000 && !firmware) return;
    this.seen.set(device.id, this.now());
    await this.db.put(owner, "devices", {
      ...device,
      lastSeenAt: new Date(this.now()).toISOString(),
      ...(firmware ? { firmware: firmware.slice(0, 40) } : {}),
    });
  }

  /** Told when a device is removed, so its open connection can be closed. */
  onRemoved(hook: (deviceId: string) => void) {
    this.removedHooks.push(hook);
  }

  /** Told when a device's settings change, so it can be sent the new ones at once. */
  onSettingsChanged(hook: (deviceId: string) => void) {
    this.settingsHooks.push(hook);
  }

  /** Set by whatever holds the devices' connections: sends one an action now, true if it was connected. */
  onAction(hook: (deviceId: string, action: WatchAction) => boolean) {
    this.actionHook = hook;
  }
  /** Set by whatever holds the devices' connections: a watch's saved Wi-Fi names, and forgetting one. */
  onWifi(hook: WatchWifiHook) {
    this.wifiHook = hook;
  }
  /** The Wi-Fi names a watch last reported, or null when it hasn't (older software, or not since the server started). */
  wifiOf(deviceId: string) {
    return this.wifiHook?.list(deviceId) ?? null;
  }
  /** Whether the watch is connected right now (false when nothing holds the connections). */
  isOnline(deviceId: string) {
    return this.wifiHook?.connected(deviceId) ?? false;
  }
  forgetWifi(deviceId: string, name: string) {
    return this.wifiHook?.forget(deviceId, name) ?? Promise.resolve({ status: "offline" as const });
  }
  /** Asks a connected watch to do something now (start a recording, turn its screen off). False when it isn't connected. */
  act(deviceId: string, action: WatchAction) {
    return this.actionHook?.(deviceId, action) ?? false;
  }

  list(owner: string) {
    return this.db.list<Device>(owner, "devices");
  }

  get(owner: string, id: string) {
    return this.db.get<Device>(owner, "devices", id);
  }

  /** Changes some of a device's idle-screen settings (the rest stay as they were). */
  /** One settings change at a time per device: the watch can send several at once (after a reconnect), and each reads the last. */
  private readonly settingsQueue = new Map<string, Promise<unknown>>();
  setSettings(owner: string, id: string, patch: Partial<DeviceSettings>): Promise<DeviceSettings> {
    const before = this.settingsQueue.get(id) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(() => this.setSettingsNow(owner, id, patch));
    this.settingsQueue.set(id, run);
    void run
      .finally(() => {
        if (this.settingsQueue.get(id) === run) this.settingsQueue.delete(id);
      })
      .catch(() => undefined);
    return run;
  }
  private async setSettingsNow(owner: string, id: string, patch: Partial<DeviceSettings>) {
    const device = await this.db.get<Device>(owner, "devices", id);
    if (!device) throw new AppError("That device isn’t on your list.", 404);
    const next = { ...settingsOf(device), ...patch };
    next.idleAfter = Math.max(0, Math.min(600, Math.round(next.idleAfter)));
    next.dimAfter = Math.max(0, Math.min(3600, Math.round(next.dimAfter)));
    next.volume = Math.max(0, Math.min(100, Math.round(next.volume)));
    next.brightness = Math.max(10, Math.min(100, Math.round(next.brightness)));
    next.screenOffAfter = Math.max(0, Math.min(3600, Math.round(next.screenOffAfter)));
    if (!WATCH_ACCENTS.includes(next.accent)) next.accent = "amber";
    if (!DOUBLE_PRESS.includes(next.doublePress)) next.doublePress = "record";
    await this.db.put(owner, "devices", { ...device, settings: next });
    for (const hook of this.settingsHooks) hook(id);
    return next;
  }

  async rename(owner: string, id: string, name: string) {
    const device = await this.db.get<Device>(owner, "devices", id);
    if (!device) throw new AppError("That device isn’t on your list.", 404);
    return this.db.put(owner, "devices", { ...device, name: name.trim().slice(0, 40) });
  }

  /** Turns a device off for good: its tokens stop working at once. */
  async remove(owner: string, id: string) {
    const device = await this.db.get<Device>(owner, "devices", id);
    if (!device) throw new AppError("That device isn’t on your list.", 404);
    for (const { value } of await this.db.scan<TokenRecord>("device-tokens"))
      if (value.deviceId === id && value.owner === owner)
        await this.db.remove("system", "device-tokens", value.id);
    await this.db.remove(owner, "devices", id);
    this.seen.delete(id);
    this.statuses.delete(id);
    for (const hook of this.removedHooks) hook(id);
    return { ok: true as const, id };
  }
}

/** The idle-screen settings in plain words, for the agent to say. */
export function describeSettings(settings: DeviceSettings) {
  // What the chosen face really draws (the weather and meeting appear only on the faces that have room for them).
  const face = settings.face ?? "info";
  const shows = [
    face === "analog"
      ? "Analog, a dial with hands and the date"
      : face === "neon"
        ? "Neon, big glowing digits and the date"
        : face === "neddy"
          ? "Neddy, on a dial with his arms as the clock's hands"
          : "Info, the clock and the date",
    ...(settings.showWeather && (face === "info" || face === "neon") ? ["the weather"] : []),
    ...(settings.showMeeting && face === "info" ? ["the next meeting"] : []),
    ...(settings.showBattery ? ["the battery level"] : []),
  ];
  const raise = settings.raiseToWake
    ? settings.dim
      ? "raise to wake is on (raising the wrist brightens the screen once it has dimmed)"
      : "raise to wake is on, but the screen never dims, so there's nothing for it to brighten until dimming is on"
    : "raise to wake is off";
  const rotate = settings.autoRotate
    ? "auto-rotate is on (the round watch's picture flips to stay upright when it's held upside down)"
    : "auto-rotate is off";
  const phone = settings.phoneOnly
    ? "phone-only mode is on (the watch's Wi-Fi is off and it talks through the linked phone; recordings wait on the watch until it's off)"
    : "phone-only mode is off (it uses Wi-Fi first, and a linked phone when there's no Wi-Fi)";
  const saver = settings.batterySaver
    ? `battery saver is on${
        settings.sleepWhenIdle
          ? ` (and the watch sleeps with its Wi-Fi off once the screen has been dark for a minute, so it takes a few seconds to reconnect after a press${
              settings.deepRest
                ? ", and after 20 minutes dark it goes into deep rest, where only a press of either button wakes it, not a touch or a raise"
                : ", and deep rest is off, so a touch still wakes it however long it has been dark"
            })`
          : " (sleeping with Wi-Fi off is off, so it stays connected)"
      }`
    : "battery saver is off";
  const sound =
    settings.volume === 0
      ? "the speaker is muted"
      : `the speaker volume is ${settings.volume} percent`;
  const wake = settings.wakeDoubleTap
    ? "a dark screen wakes on a double tap or a button press (a single touch doesn't, so a brush in a pocket won't wake it)"
    : "a dark screen wakes on any touch";
  const entrance = settings.entrance
    ? "when it's switched on or restarts, Neddy flies in on his jetpack, and when it's turned off he waves goodbye and flies off (a tap or a button press skips either one)"
    : "it starts and turns off without Neddy's jetpack entrance and goodbye";
  const lowBattery = settings.batteryMoment
    ? "at 20% and again at 10% battery Neddy knocks on the glass and points at a battery that needs filling"
    : "there's no low-battery animation";
  const charging = settings.chargeMoment
    ? "when it's plugged in Neddy has a cup of tea beside a filling battery, and he cheers when it's full"
    : "there's no charging animation";
  const notices = settings.notices
    ? `Neddy's notices (heads-ups) show on it${settings.noticeChime ? " with a sound (Neddy's knocks on the glass, or a soft chime)" : ", silently"}`
    : "Neddy's notices (heads-ups) don't show on it";
  const look = `the screen's brightness is ${settings.brightness} percent; the colour is ${settings.accent}; ${settings.screenOffAfter > 0 ? `the screen goes dark after ${spokenSeconds(settings.screenOffAfter)} of quiet` : "the screen doesn't go dark by itself"}; a double press of the big button (PWR on the 2.06) ${settings.doublePress === "record" ? "starts a recording" : settings.doublePress === "talk" ? "starts hands-free talk" : "does nothing"}`;
  return settings.idleAfter === 0
    ? `the idle screen is off; ${sound}; ${saver}; ${raise}; ${rotate}; ${phone}; ${notices}; ${wake}; ${entrance}; ${lowBattery}; ${charging}; ${look}`
    : `${sound}; ${saver}; the idle screen comes on after ${settings.idleAfter} seconds of quiet, showing the watch face ${shows.join(", ")}, and ${settings.dim ? (settings.dimAfter > 0 ? `dims after ${spokenSeconds(settings.dimAfter)} of quiet` : "dims after a minute") : "stays bright"}; Neddy's animation is ${settings.animation}; ${raise}; ${rotate}; ${phone}; ${notices}; ${wake}; ${entrance}; ${lowBattery}; ${charging}; ${look}`;
}
function spokenSeconds(s: number) {
  return s < 60
    ? `${s} seconds`
    : s % 60 === 0
      ? `${s / 60} minute${s === 60 ? "" : "s"}`
      : `${s} seconds`;
}

/** The chat's one tool for devices: pair one with the code on its screen, list, rename or remove. */
export function deviceToolSpecs(
  devices: Devices,
  owner: string,
  options: { talkReady?: boolean; notices?: WristNotices; now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  /** Which device a spoken request means: its name, or any of its words, or "the first / second / last one". */
  const pick = (list: Device[], wanted?: string) => {
    const said = (wanted ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ");
    // People call it "my watch", "the wearable", "the screen": those words only name the kind of
    // thing, unless one of their devices is really called that.
    const kind = ["watch", "wearable", "board", "gadget", "screen", "neddy", "little", "small"];
    const words = said
      .split(/\s+/)
      .filter(
        (word) =>
          word &&
          !["my", "the", "device", "one"].includes(word) &&
          !(
            kind.includes(word) && !list.some((device) => device.name.toLowerCase().includes(word))
          ),
      );
    if (!words.length) return list.length === 1 ? list[0] : undefined;
    const ordinal = { first: 0, second: 1, third: 2, last: list.length - 1 } as Record<
      string,
      number
    >;
    for (const word of words)
      if (word in ordinal && !list.some((device) => device.name.toLowerCase().includes(word)))
        return list[ordinal[word] as number];
    const exact = list.filter((device) => device.name.toLowerCase() === said.trim());
    if (exact.length === 1) return exact[0];
    const matches = list.filter((device) => {
      const name = device.name.toLowerCase();
      return words.every((word) => name.includes(word));
    });
    return matches.length === 1 ? matches[0] : undefined;
  };
  /** By voice, what a tap on the watch's notice does (Got it, Later, Not useful), and every watch drops it. */
  const answerNotice = async (answer: "dismiss" | "later" | "not_useful") => {
    const notices = options.notices;
    const notice = notices ? await notices.onScreen(owner) : undefined;
    if (!notices || !notice)
      return {
        error:
          "There's no unanswered notice on their watch (it may have been answered already). If they meant something else, ask what.",
      };
    const what = `“${notice.title}”`;
    // "Later" on one that can't come back in time: leave it where it is rather than clear it.
    if (answer === "later" && !(await notices.canLater(owner, notice)))
      return {
        answered: false,
        message: `${what} can't come back later (it would be too late by then), so it stays on the watch. Tell them, and ask if they want it cleared.`,
      };
    const result = await notices.answer(owner, wireId(notice), answer);
    if (!result) return { error: "That notice was already answered." };
    const minutes =
      "back" in result && result.back ? Math.max(1, Math.round((result.back - now()) / 60_000)) : 0;
    return {
      answered: true,
      message:
        result.outcome === "later"
          ? `Put off: ${what} comes back on the watch ${minutes ? `in about ${minutes} minutes` : "later, at its own time"}. Say so in a few words.`
          : result.stopped?.how === "off"
            ? `Cleared ${what}. That's the second time in two weeks, so you've turned off “${result.stopped.label}” heads-ups. Tell them, and that “turn that heads-up back on” brings them back.`
            : result.stopped?.how === "paused"
              ? `Cleared ${what}. That's the second not useful in two weeks, so you've paused “${result.stopped.label}” notices for up to two weeks. Tell them, and that “turn ${result.stopped.short.toLowerCase()} back on” brings them back sooner.`
              : result.outcome === "less"
                ? `Cleared ${what} and noted it as not useful. A second one for the same kind within two weeks pauses that kind. Say so briefly.`
                : `Cleared ${what} from the watch.`,
    };
  };
  return [
    {
      name: "manage_devices",
      description:
        "The person's Neddy watch or watches (also called a device, wearable or gadget: a small watch-style board with a screen they hold a button on to talk). When they say “my watch”, “the watch screen”, “the idle screen” or “turn the screen down”, this is the tool, and with one watch you need no name. Actions (do): 'pair' adds one, using the six-digit code on the device's screen (say “code”, not “PIN”) and an optional name; 'list' shows them, their idle-screen settings and the watch's last report of itself (battery percentage and whether it is charging, Wi-Fi strength or that it's talking through the phone's Neddy watch link app, how long it has been on): use it for “how’s my watch’s battery?” and never guess; 'rename' needs name (which one) and new_name; 'settings' changes the idle screen (its home screen: the clock, weather, next meeting and battery level it shows after a quiet spell, 10 seconds by default, and again after every answer): idle_after_seconds (0 turns the idle screen off), brightness (how bright the screen is while on, 10 to 100 percent; “turn the screen down” or “it’s too bright” means a lower number, “brighter” a higher one), dim (dim the screen after a quiet spell), dim_after_seconds (how many seconds of quiet before it dims, for “dim it after 5 seconds”; 0 goes back to the usual minute after the idle screen comes on; it only dims once the idle screen is on, so idle_after_seconds must be on too and a small number like 5 is best), battery_saver (the Wi-Fi radio sleeps between messages and the processor runs slower, to make the battery last longer; Neddy’s first word can come a moment later; “my battery drains fast” means turn it on), sleep_when_idle (with the battery saver on, after the screen has been dark for a minute the watch turns its Wi-Fi off and sleeps, so it lasts all day; after a press it takes 2 to 4 seconds to reconnect, and Neddy can’t reach it while it sleeps; on by default; turn it off if they want it always ready), volume (how loud the speaker is, 0 to 100; “it’s too loud” or “turn it down” means a lower number, and there is no louder-than-100), show_weather, show_meeting, show_battery, animation (how smoothly Neddy moves: saver, normal or smooth), face (the watch face: info, analog, neon or neddy (Neddy on a dial, with his arms as the clock's hands); on the watch itself: tap the clock icon in the menu, swipe to a face and tap it; the big button goes back without changing it), screen_off_after_seconds (the screen goes dark by itself after this much quiet; 0 never; a double tap, a press or a raised wrist wakes it (any touch if double_tap_to_wake is off)), color (the watch's accent colour: amber, blue, green or pink), double_press (what two quick presses of the watch's big button (PWR on the 2.06) do: record (start a recording in the mode used last), talk (hands-free talk) or none), raise_to_wake (raising their wrist brightens the screen once it has dimmed, like a normal watch; it needs dim on, it is off until they ask for it, and it uses a little battery), auto_rotate (the round watch flips its picture to stay right side up when it's held upside down; held sideways it stays as it is; on by default; “keep the screen still”, “stop it turning” or “it keeps flipping” means turn it off), phone_only (the watch keeps its Wi-Fi off and talks to Neddy only through their linked Android phone, which needs the Neddy watch link app running nearby; for “use my phone instead of Wi-Fi”, “turn my watch’s Wi-Fi off” or “test the phone link”; off by default; it switches over a few seconds after your answer has finished playing (or when the watch next connects); for “use Wi-Fi again”, “turn my watch’s Wi-Fi back on” or “stop using my phone”, set it false; the watch refuses it when no phone is linked (they link one in the Neddy app with the Neddy watch link app on their Android phone: You › Account › Your devices › Link this phone; nothing is done on the watch); recordings wait on the watch until it’s off; if the phone isn’t there the watch can’t talk, and while the watch can’t reach Neddy a change to phone_only can’t reach it either, so tell them to turn it off on the watch itself: Settings, Phone only (the page before Demo)), notices (Neddy's notices, the heads-ups he tells them first, such as time to leave, a clash or a receipt to add, show on the watch as a card, brought by Neddy knocking on the glass three times (with Animation on saver it's a plain card with a soft chime, and no knocking); if it's still unanswered he knocks again each time they wake the screen (up to three times) and once 30 seconds after it came if the screen is still on, but he never lights a dark screen for it; on by default; “stop sending notices to my watch” means false), notice_chime (the sound when a notice arrives: Neddy's knocks on the glass, or a soft chime when Animation is on saver; it also silences the knocks of the low-battery animation and the notes of the charging animation; “no chime”, “stop it dinging”, “stop the knocking” means false), double_tap_to_wake (a dark screen wakes only on a double tap or a button press, so a brush in a pocket doesn't turn it on; on by default; “wake on any touch” means false), startup_animation (Neddy flies in on his jetpack with a soft whoosh each time the watch is switched on or restarts, about 4½ seconds, and when it's turned off he waves goodbye and flies up off the screen before the power goes, about 4½ seconds (not when the screen is dark or dimmed, or below 5% battery); a tap or a press of either button skips either one; on by default; “skip the entrance”, “no animation when it starts”, “no goodbye animation” means false (it turns both off: tell them so); the entrance changes from the next start), low_battery_animation (at 20% and again at 10% battery Neddy knocks on the glass and points at a battery that needs filling, the next time the idle face is showing; on by default; it needs the idle screen on, since it plays on the clock face; “stop the low battery animation” means false and “turn the low battery animation back on” means true; the face still shows the battery level if show_battery is on), charging_animation (when the watch is plugged in Neddy sits down with a cup of tea beside a battery as it fills, and when it reaches 100% while still plugged in he jumps and cheers, each with a few soft notes (silent with notice_chime off), the next time the idle face is showing (the tea only within 5 minutes of plugging in); on by default; it needs the idle screen on, doesn't play with Animation on saver, and never lights a dark screen; “stop the charging animation” means false and “turn the charging animation back on” means true), for the device named in name; 'power_off' turns the watch off completely (“turn my watch off”, “switch it off”), once its answer has finished playing: it then uses almost no battery and Neddy can't reach it until they press its big button (PWR on the 2.06) until the screen lights, about half a second, which turns it back on; if it's plugged in it stays on and the watch says to unplug it first; 'notice' answers the notice on their watch's screen, the same as tapping it there (answer: dismiss for “clear it”, “got it”, “OK”; later for “later”, “remind me later”, “not now”; not_useful for “that wasn't useful”, “don't need those”), and never needs a name; 'record' starts a recording on the watch itself now (mode: note for a voice note written down word for word, idea for a brain dump sorted into a list, meeting for a meeting written up with its summary, dream for a dream kept with a title; “record this meeting on my watch”, “start a voice note”), once its answer has finished playing; Wi-Fi is off while it records, so Neddy can't hear or talk until they stop it with a hold on the red stop button on the watch's screen or a press of its big button (PWR on the 2.06), and it is sent when they stop; 'screen_off' turns the watch's screen dark now (once its answer has finished; a double tap or a press wakes it); 'add_wifi' is about saving another Wi-Fi on the watch, such as their phone's hotspot for when they're away from home (the watch keeps up to five and joins whichever it finds; for “add my hotspot to my watch”, “set up Wi-Fi on my watch”, “my watch needs a new Wi-Fi”): the easy way is in the Neddy app, under You › Account › Your devices, on the watch's card: Add a Wi-Fi, where they type its name and password while the watch is connected (at home, before they leave); tell them that, and never ask them to say a password out loud. To forget a saved Wi-Fi, use forget_wifi (or they tap Forget next to it in the same place); 'remove' is never for a Wi-Fi, it removes the whole watch. Only call add_wifi when they want the watch's own setup instead (it restarts and shows a code to scan with their phone, which is hard while the phone is the hotspot); 'demo' plays Neddy's demo on the watch (“show me a demo”, “show off the watch”, “do your tricks”): about 30 seconds of his moments with their sounds (silent if the watch's volume is 0; it plays even with Animation on saver), once its answer has finished playing: the jetpack entrance, three knocks on the glass and a sample heads-up held up on paper, the low-battery knock, his tea break as if plugged in, then his goodbye (he flies off; the watch stays on), then the watch's usual screen; a tap or either button stops it (so does Neddy talking: it starts only once your answer has finished, so keep the answer short and say nothing after it), and it's on the watch too (Settings, the last page, PLAY DEMO); 'torch' turns on the watch's flashlight (“turn on the flashlight on my watch”, “I need a light”): the whole screen white at full brightness, once your answer has finished playing; a tap on the screen or either button turns it off, and it turns itself off after 5 minutes; it's on the watch too (the flashlight icon at the top of the menu); 'torch_off' turns it off (“turn the flashlight off”); 'tour' replays the short tour a watch gives once after pairing (“show me how to use my watch”, “teach me the buttons”): hello by name, then they hold the small button and say hi (Neddy answers), then press the big button for the menu (BOOT and PWR on the 2.06), then “We did it!”, about 30 seconds, once its answer has finished playing; a tap on the watch moves it on, and the big button on its first screen skips it; record, screen_off, power_off, demo, tour, torch, torch_off and add_wifi all need the watch switched on and connected; 'forget_wifi' takes a saved Wi-Fi off the watch (wifi_name, exactly as 'list' shows it under wifi.saved; “forget my hotspot on my watch”): first ask them to confirm, then call again with confirm true; 'list' also says which Wi-Fi the watch has saved and the one it's on, for “which Wi-Fi does my watch know?”; 'remove' needs name and turns one off for good: first say which device you mean and ask them to confirm, then call again with confirm true. Nothing is drawn on their screen by this.",
      parameters: z.object({
        do: z.enum([
          "pair",
          "list",
          "rename",
          "remove",
          "settings",
          "record",
          "screen_off",
          "add_wifi",
          "forget_wifi",
          "notice",
          "power_off",
          "demo",
          "tour",
          "torch",
          "torch_off",
        ]),
        double_tap_to_wake: z
          .boolean()
          .optional()
          .describe(
            "settings: a dark screen wakes only on a double tap or a button press (on by default)",
          ),
        startup_animation: z
          .boolean()
          .optional()
          .describe(
            "settings: Neddy's jetpack entrance when the watch starts and his goodbye when it's turned off; one switch for both (on by default)",
          ),
        low_battery_animation: z
          .boolean()
          .optional()
          .describe("settings: Neddy's knock and battery at 20% and 10% (on by default)"),
        charging_animation: z
          .boolean()
          .optional()
          .describe(
            "settings: Neddy's tea when plugged in and his cheer when full (on by default)",
          ),
        answer: z
          .enum(["dismiss", "later", "not_useful"])
          .optional()
          .describe("notice: what to do with the notice on the watch's screen"),
        notices: z
          .boolean()
          .optional()
          .describe("settings: Neddy's notices (heads-ups) show on the watch (on by default)"),
        notice_chime: z
          .boolean()
          .optional()
          .describe("settings: a soft chime when a notice arrives on the watch (on by default)"),
        mode: z
          .enum(WATCH_RECORD_MODES)
          .optional()
          .describe(
            "record: note (word for word), idea (brain dump, sorted), meeting (written up), dream (title and a line); if they don't say which and it isn't clear (they may be in a meeting), ask before starting",
          ),
        code: z.string().max(20).optional().describe("The six digits on the device's screen"),
        name: z.string().max(40).optional().describe("The device's name, or how they described it"),
        new_name: z.string().max(40).optional(),
        confirm: z
          .boolean()
          .optional()
          .describe("True only after they said yes to removing it, or to forgetting the Wi-Fi"),
        wifi_name: z
          .string()
          .max(64)
          .optional()
          .describe("forget_wifi: the saved Wi-Fi's name, exactly as 'list' gives it"),
        idle_after_seconds: z
          .number()
          .int()
          .min(0)
          .max(600)
          .optional()
          .describe("settings: seconds of quiet before the idle screen shows; 0 = never"),
        dim: z.boolean().optional().describe("settings: dim the idle screen after a minute"),
        dim_after_seconds: z
          .number()
          .int()
          .min(0)
          .max(3600)
          .optional()
          .describe(
            "settings: seconds of quiet before the screen dims (it also turns dimming on); 0 = the usual minute after the idle screen comes on",
          ),
        volume: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe(
            "settings: how loud the watch's speaker is, 0 (muted) to 100; it is 85 until changed, so for “a bit quieter” try 60 and for “much quieter” 35; read the current one with do list first for “louder” or “quieter”",
          ),
        battery_saver: z
          .boolean()
          .optional()
          .describe("settings: save battery (Wi-Fi sleeps between messages, slower processor)"),
        brightness: z
          .number()
          .int()
          .min(10)
          .max(100)
          .optional()
          .describe(
            "settings: how bright the watch's screen is while on, 10 to 100 percent (100 until changed; read the current one with do list first for “brighter” or “dimmer”)",
          ),
        screen_off_after_seconds: z
          .number()
          .int()
          .min(0)
          .max(3600)
          .optional()
          .describe("settings: seconds of quiet before the screen goes dark by itself; 0 never"),
        color: z.enum(WATCH_ACCENTS).optional().describe("settings: the watch's accent colour"),
        double_press: z
          .enum(DOUBLE_PRESS)
          .optional()
          .describe(
            "settings: what two quick presses of the big button (PWR) do: record (start a recording in the mode used last), talk (hands-free), none",
          ),
        sleep_when_idle: z
          .boolean()
          .optional()
          .describe(
            "settings: with the saver on, Wi-Fi off and sleep once the screen has been dark for a minute (all-day battery); a press wakes it in a few seconds",
          ),
        deep_rest: z
          .boolean()
          .optional()
          .describe(
            "settings: deep rest, after 20 minutes dark on battery the watch sleeps deeply and only a press of either button wakes it (not a touch or a raise); on by default, needs sleep_when_idle",
          ),
        show_weather: z.boolean().optional().describe("settings: weather on the idle screen"),
        show_meeting: z.boolean().optional().describe("settings: next meeting on the idle screen"),
        show_battery: z
          .boolean()
          .optional()
          .describe("settings: the small battery level on the idle screen"),
        face: z
          .enum(["info", "analog", "neon", "neddy"])
          .optional()
          .describe(
            "settings: the watch face: info (clock, weather, next meeting), analog (a dial with hands), neon (big glowing digits) or neddy (Neddy on a dial, his arms are the hands)",
          ),
        raise_to_wake: z
          .boolean()
          .optional()
          .describe(
            "settings: raising the wrist brightens the screen once it has dimmed (needs dim on; off until they ask)",
          ),
        auto_rotate: z
          .boolean()
          .optional()
          .describe(
            "settings: the round watch flips its picture to stay right side up when held upside down (on by default)",
          ),
        phone_only: z
          .boolean()
          .optional()
          .describe(
            "settings: the watch keeps its Wi-Fi off and talks only through the linked Android phone (off by default)",
          ),
        animation: z
          .enum(["saver", "normal", "smooth"])
          .optional()
          .describe(
            "settings: how smoothly Neddy moves on the watch: saver (saves battery), normal, smooth (the most frames; uses more battery)",
          ),
      }),
      execute: async (input: {
        do:
          | "pair"
          | "list"
          | "rename"
          | "remove"
          | "settings"
          | "record"
          | "screen_off"
          | "add_wifi"
          | "forget_wifi"
          | "notice"
          | "power_off"
          | "demo"
          | "tour"
          | "torch"
          | "torch_off";
        double_tap_to_wake?: boolean;
        startup_animation?: boolean;
        low_battery_animation?: boolean;
        charging_animation?: boolean;
        answer?: "dismiss" | "later" | "not_useful";
        notices?: boolean;
        notice_chime?: boolean;
        mode?: (typeof WATCH_RECORD_MODES)[number];
        idle_after_seconds?: number;
        dim?: boolean;
        dim_after_seconds?: number;
        volume?: number;
        battery_saver?: boolean;
        sleep_when_idle?: boolean;
        deep_rest?: boolean;
        brightness?: number;
        screen_off_after_seconds?: number;
        color?: WatchAccent;
        double_press?: (typeof DOUBLE_PRESS)[number];
        show_weather?: boolean;
        show_meeting?: boolean;
        show_battery?: boolean;
        raise_to_wake?: boolean;
        auto_rotate?: boolean;
        phone_only?: boolean;
        animation?: "saver" | "normal" | "smooth";
        face?: "info" | "analog" | "neon" | "neddy";
        code?: string;
        name?: string;
        new_name?: string;
        confirm?: boolean;
        wifi_name?: string;
      }) => {
        const list = await devices.list(owner);
        try {
          if (input.do === "list")
            return {
              devices: list.map((device) => ({
                name: device.name,
                model: device.model,
                lastSeenAt: device.lastSeenAt ?? null,
                idleScreen: describeSettings(settingsOf(device)),
                report: devices.statusText(device.id),
                wifi: (() => {
                  const wifi = devices.wifiOf(device.id);
                  if (!wifi)
                    return "unknown (the watch hasn't said since it last connected, or its software is older)";
                  return devices.isOnline(device.id)
                    ? { saved: wifi.networks, inUseNow: wifi.inUse }
                    : { saved: wifi.networks, lastOn: wifi.inUse, connectedNow: false };
                })(),
              })),
              message: list.length
                ? `They have ${list.length} device${list.length === 1 ? "" : "s"}.`
                : "They have no devices yet. To add one, the device shows a six-digit code and they say the digits here.",
            };
          if (input.do === "notice") return await answerNotice(input.answer ?? "dismiss");
          if (input.do === "pair") {
            const parsed = pairClaimSchema.safeParse({
              code: input.code ?? "",
              ...(input.name ? { name: input.name } : {}),
            });
            if (!parsed.success)
              return { error: "I need the six digits shown on the device’s screen." };
            const device = await devices.claim(owner, parsed.data);
            return {
              paired: true,
              name: device.name,
              message:
                options.talkReady === false
                  ? `Paired as “${device.name}”, but talking with devices isn’t switched on yet, so it can’t answer for now. Tell them to ask whoever looks after Neddy to turn it on.`
                  : `Paired as “${device.name}”. The device should let them know it’s ready within a little while. They hold its button to talk. It uses call minutes, like a phone call.`,
            };
          }
          const device = pick(list, input.name);
          if (!device)
            return {
              error: list.length
                ? `Which device? They have: ${list.map((item) => item.name).join(", ")}.`
                : "They have no devices.",
            };
          if (input.do === "settings") {
            const patch: Partial<DeviceSettings> = {
              ...(input.idle_after_seconds !== undefined
                ? { idleAfter: input.idle_after_seconds }
                : {}),
              ...(input.dim !== undefined ? { dim: input.dim } : {}),
              ...(input.dim_after_seconds !== undefined
                ? {
                    dimAfter: input.dim_after_seconds,
                    ...(input.dim_after_seconds > 0 && input.dim === undefined
                      ? { dim: true }
                      : {}),
                  }
                : {}),
              ...(input.volume !== undefined ? { volume: input.volume } : {}),
              ...(input.battery_saver !== undefined ? { batterySaver: input.battery_saver } : {}),
              ...(input.sleep_when_idle !== undefined
                ? { sleepWhenIdle: input.sleep_when_idle }
                : {}),
              ...(input.deep_rest !== undefined
                ? {
                    deepRest: input.deep_rest,
                    ...(input.deep_rest && input.sleep_when_idle === undefined
                      ? { sleepWhenIdle: true }
                      : {}),
                  }
                : {}),
              ...(input.show_weather !== undefined ? { showWeather: input.show_weather } : {}),
              ...(input.show_meeting !== undefined ? { showMeeting: input.show_meeting } : {}),
              ...(input.show_battery !== undefined ? { showBattery: input.show_battery } : {}),
              ...(input.animation !== undefined ? { animation: input.animation } : {}),
              ...(input.face !== undefined ? { face: input.face } : {}),
              ...(input.raise_to_wake !== undefined ? { raiseToWake: input.raise_to_wake } : {}),
              ...(input.auto_rotate !== undefined ? { autoRotate: input.auto_rotate } : {}),
              ...(input.phone_only !== undefined ? { phoneOnly: input.phone_only } : {}),
              ...(input.brightness !== undefined ? { brightness: input.brightness } : {}),
              ...(input.screen_off_after_seconds !== undefined
                ? { screenOffAfter: input.screen_off_after_seconds }
                : {}),
              ...(input.color !== undefined ? { accent: input.color } : {}),
              ...(input.double_press !== undefined ? { doublePress: input.double_press } : {}),
              ...(input.notices !== undefined ? { notices: input.notices } : {}),
              ...(input.notice_chime !== undefined ? { noticeChime: input.notice_chime } : {}),
              ...(input.double_tap_to_wake !== undefined
                ? { wakeDoubleTap: input.double_tap_to_wake }
                : {}),
              ...(input.startup_animation !== undefined
                ? { entrance: input.startup_animation }
                : {}),
              ...(input.low_battery_animation !== undefined
                ? { batteryMoment: input.low_battery_animation }
                : {}),
              ...(input.charging_animation !== undefined
                ? { chargeMoment: input.charging_animation }
                : {}),
            };
            if (!Object.keys(patch).length)
              return {
                settings: describeSettings(settingsOf(device)),
                message: `${device.name}'s idle screen: ${describeSettings(settingsOf(device))}.`,
              };
            // Phone only needs a linked phone: the watch's last report says whether it has one (the watch refuses it anyway).
            let phoneNote = "";
            if (patch.phoneOnly === true && devices.statusOf(device.id)?.phoneLinked === false) {
              delete patch.phoneOnly;
              phoneNote = ` ${device.name} has no linked phone, so phone-only mode can't go on. Link one first: on their Android phone, with the Neddy watch link app installed, open the Neddy app, go to You, Account, Your devices and tap Link this phone. Nothing needs doing on the watch.`;
              if (!Object.keys(patch).length) return { changed: false, message: phoneNote.trim() };
            }
            if (patch.phoneOnly === true && devices.statusOf(device.id) === undefined)
              phoneNote = ` It turns on only if a phone is linked to ${device.name}; if none is, the watch turns it back off.`;
            const unreachable = patch.phoneOnly !== undefined && !devices.isOnline(device.id);
            const next = await devices.setSettings(owner, device.id, patch);
            return {
              changed: true,
              message: `Done. ${device.name}'s idle screen: ${describeSettings(next)}. ${
                unreachable
                  ? `${device.name} isn't connected right now, so it hears this only once it reaches Neddy again. To change it now, use the watch itself: Settings, Phone only (the page before Demo).`
                  : "The device gets it within a few seconds."
              }${phoneNote}`,
            };
          }
          if (
            input.do === "record" ||
            input.do === "screen_off" ||
            input.do === "add_wifi" ||
            input.do === "power_off" ||
            input.do === "demo" ||
            input.do === "tour" ||
            input.do === "torch" ||
            input.do === "torch_off"
          ) {
            const action: WatchAction =
              input.do === "record"
                ? { do: "record", mode: input.mode ?? "note" }
                : input.do === "add_wifi"
                  ? { do: "add_wifi" }
                  : input.do === "power_off"
                    ? { do: "power_off" }
                    : input.do === "demo"
                      ? { do: "demo" }
                      : input.do === "tour"
                        ? { do: "tour" }
                        : input.do === "torch"
                          ? { do: "torch" }
                          : input.do === "torch_off"
                            ? { do: "torch_off" }
                            : { do: "screen_off" };
            if (!devices.act(device.id, action))
              return {
                error: `${device.name} isn't connected right now (it may be off, asleep with its Wi-Fi off, or out of Wi-Fi range), so it can't be asked. Tell them to press a button on it to wake it, then ask again${input.do === "record" ? ", or to start the recording on the watch: press its big button (PWR on the 2.06), tap Record and hold the circle" : input.do === "add_wifi" ? ", or to add it on the watch: press its big button (PWR on the 2.06), tap Info, swipe up twice to Wi-Fi and tap Add Wi-Fi" : ""}.`,
              };
            if (input.do === "add_wifi")
              return {
                asked: true,
                message: `${device.name} opens its Wi-Fi setup in a moment (right after any answer it's playing): it restarts and shows a code. Tell them briefly: scan it with their phone (on an iPhone, tap the watch's screen first), pick the Wi-Fi and type its password. Only if it's their phone's hotspot: turn the hotspot on first (iPhone: Settings, Personal Hotspot, with Maximize Compatibility on if they see it; Android: the 2.4 GHz band). The big button (PWR on the 2.06) leaves without changing anything, and the other saved Wi-Fi stay.`,
              };
            if (input.do === "torch")
              return {
                asked: true,
                message: `${device.name}'s flashlight comes on in a moment (right after any answer it's playing): the whole screen white at full brightness. It won't come on while it's recording or playing its demo. A tap on the screen or either button turns it off, and it turns itself off after 5 minutes. Tell them it's coming on in one short sentence and say nothing after it.`,
              };
            if (input.do === "torch_off")
              return {
                asked: true,
                message: `${device.name}'s flashlight goes off in a moment (right after any answer it's playing). Say so in a few words.`,
              };
            if (input.do === "tour")
              return {
                asked: true,
                message: `${device.name} starts its short tour in a moment (right after this answer has played), about 30 seconds: hello, then they learn the two buttons by using them (hold the small button and say hi, then press the big button for the menu; BOOT and PWR on the 2.06). Say so in one short sentence, and that a tap on the watch moves it on.`,
              };
            if (input.do === "demo")
              return {
                asked: true,
                message: `${device.name} plays the demo in a moment (right after this answer has played), about 30 seconds: Neddy flies in on his jetpack, knocks on the glass three times and holds up a sample heads-up, does the low-battery knock, has a cup of tea as if plugged in, then waves goodbye and flies off. Say so in one short sentence (no need to list every moment), and that a tap or a press of either button stops it.`,
              };
            if (input.do === "power_off")
              return {
                asked: true,
                message: `${device.name} turns itself off in a moment (right after this answer has played; if its screen is on, Neddy may wave goodbye and fly off first; don't promise it): everything on it switches off, so it uses almost no battery and Neddy can't reach it. If it's plugged in it stays on and the watch says to unplug it first. Tell them in one short sentence, and that pressing its big button (PWR on the 2.06) until the screen lights turns it back on.`,
              };
            return input.do === "record"
              ? {
                  asked: true,
                  message: `${device.name} starts a ${RECORD_WORDS[input.mode ?? "note"]} recording in a moment (right after any answer it's playing). Say so in one short sentence, including how to stop it (hold the red stop button on the watch's screen, or press its big button, PWR on the 2.06). While it records, the watch's Wi-Fi is off, so it can't talk to Neddy until they stop it; then it's sent.`,
                }
              : {
                  asked: true,
                  message: `${device.name}'s screen goes dark in a moment. ${settingsOf(device).wakeDoubleTap ? "A double tap or a button press wakes it." : "A touch or a press wakes it."}`,
                };
          }
          if (input.do === "forget_wifi") {
            const wifi = devices.wifiOf(device.id);
            if (!wifi)
              return {
                error: `${device.name} hasn't said which Wi-Fi it has saved (it isn't connected, or its software is older). They can tap Forget in the app under You › Account › Your devices once it's connected.`,
              };
            const wanted = (input.wifi_name ?? "").trim().toLowerCase();
            const match =
              wifi.networks.find((net) => net.toLowerCase() === wanted) ??
              (wanted
                ? wifi.networks.filter((net) => net.toLowerCase().includes(wanted))
                : []
              ).find((_, _i, all) => all.length === 1);
            if (!match)
              return {
                error: wifi.networks.length
                  ? `Which one? ${device.name} has saved: ${wifi.networks.map((net) => `“${net}”`).join(", ")}.`
                  : `${device.name} has no Wi-Fi saved.`,
              };
            if (input.confirm !== true)
              return {
                needsConfirm: true,
                message:
                  wifi.networks.length === 1
                    ? `Ask them: forget “${match}” on ${device.name}? Warn them it's the only Wi-Fi it has: they should add the new one in the app first (You › Account › Your devices), or once the watch leaves this one it can't reach Neddy until they add one on the watch itself. Only if they say yes, call again with confirm true and the same wifi_name.`
                    : `Ask them: forget “${match}” on ${device.name}? It won't join it any more. Only if they say yes, call again with confirm true and the same wifi_name.`,
              };
            const answer = await devices.forgetWifi(device.id, match);
            return answer.status === "saved"
              ? { forgotten: true, message: `${device.name} forgot “${match}”.` }
              : {
                  error:
                    answer.status === "offline"
                      ? `${device.name} isn't connected right now, so it can't forget it. Tell them to press either button on it to wake it, then ask again.`
                      : answer.status === "no_answer"
                        ? `${device.name} didn't answer, so it may not have forgotten it. Suggest asking again in a moment.`
                        : answer.status === "refused"
                          ? `${device.name} didn't forget it. Suggest asking again, or forgetting it in the app (You › Account › Your devices).`
                          : `${device.name} doesn't have “${match}” saved any more.`,
                };
          }
          if (input.do === "rename") {
            if (!input.new_name?.trim()) return { error: "What should it be called?" };
            const taken = list.some(
              (other) =>
                other.id !== device.id &&
                other.name.toLowerCase() === input.new_name?.trim().toLowerCase(),
            );
            if (taken)
              return { error: "Another device already has that name. Pick a different one." };
            await devices.rename(owner, device.id, input.new_name);
            return { renamed: true, message: `Renamed to “${input.new_name.trim()}”.` };
          }
          if (input.confirm !== true)
            return {
              needsConfirm: true,
              message: `Ask them: remove “${device.name}” for good? It stops working at once and has to be paired again. Only if they say yes, call again with confirm true.`,
            };
          await devices.remove(owner, device.id);
          return {
            removed: true,
            message: `“${device.name}” is removed for good. To use it again it has to be paired again.`,
          };
        } catch (error) {
          if (error instanceof AppError) return { error: error.message };
          throw error;
        }
      },
    },
  ];
}
