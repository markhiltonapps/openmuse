import { createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import {
  type DeviceCard,
  deviceWire,
  plainForDevice,
} from "../../../packages/domain/src/device-card.ts";
import {
  type Device,
  type DeviceSettings,
  type DeviceStatus,
  type Devices,
  DOUBLE_PRESS,
  settingsOf,
  WATCH_ACCENTS,
} from "./devices.ts";
import { AppError } from "./errors.ts";
import type { SocketLike } from "./voice-live.ts";
import { type WristAction, type WristNotices, wireId } from "./wrist-notices.ts";

/** What the bridge needs of the voice (our own voice service's LiveVoice). */
/** What a watch is told about its link to the person's phone (phone-links.ts). */
export interface LinkFacts {
  key: string;
  phones: number;
}

export interface DeviceVoice {
  available(owner: string): Promise<boolean>;
  start(
    owner: string,
    offer: undefined,
    rehearsal: undefined,
    options: { device: true },
  ): Promise<{ sessionId: string }>;
  audioSocket(owner: string, id: string): SocketLike;
  /** Cards (the weather) the conversation wants on the device's screen; returns how to stop. */
  watchCards?(owner: string, id: string, send: (card: DeviceCard) => void): () => void;
  end(owner: string, id: string, reason?: string): Promise<void>;
}

/** The Wi-Fi networks a watch has saved, by name only (its own report; passwords never leave it). */
export interface WatchWifi {
  networks: string[];
  /** The one it is on now, when it said. */
  inUse: string | null;
}
/** What adding or removing a Wi-Fi from the app came to. */
export type WifiChange =
  | ({ status: "saved" } & WatchWifi)
  | { status: "offline" | "no_answer" | "refused" | "not_found" };

/** How long the app waits for the watch to say it saved a Wi-Fi. */
const WIFI_ANSWER_MS = 8000;

/** A name or password as the watch reads it: its UTF-8 bytes as hex, so nothing about it changes on the way (an iPhone's ’). */
/** A deep rest's length for the log: seconds when short (a rest that ends at once is the thing to spot), else minutes or hours. */
export function restLength(seconds: number): string {
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 360) / 10} h`;
}

/** What ended the watch's last deep rest, from its one-letter code. */
function restWoke(code: unknown): DeviceStatus["lastRestWoke"] {
  if (code === "s") return "small button";
  if (code === "b") return "big button";
  if (code === "t") return "alarm timer";
  return code ? "other" : null;
}

function toHex(text: string) {
  return Buffer.from(text, "utf8").toString("hex");
}
function fromHex(hex: unknown): string | null {
  if (typeof hex !== "string" || hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return null;
  return Buffer.from(hex, "hex").toString("utf8");
}

/** Where a device connects: one websocket, kept open, with its own token in a header. */
export const DEVICE_AUDIO_PATH = "/api/device/audio";
/** Control messages a device may send; anything else is ignored. */
const FROM_DEVICE = new Set([
  "gadget.get",
  "gadget.say",
  "gadget.problem",
  "gadget.say.stop",
  "ptt.start",
  "ptt.end",
  "session.close",
  "ping",
  "device.info",
  "device.setting",
  "wifi.saved",
  "device.status",
  "device.notice",
  "link.ok",
]);
const ANIMATION_LEVELS = ["saver", "normal", "smooth"] as const;
const FACES = ["info", "analog", "neon", "neddy"] as const;
/** The most audio held while a conversation is being set up (10 s of 16 kHz 16-bit mono). */
const MAX_WAITING_BYTES = 320_000;
/** One chunk of audio is at most this much (a few hundred milliseconds). */
const MAX_CHUNK_BYTES = 16_384;
const PING_MS = 20_000;
/** Checks without any sign of life before a device is let go. */
const MISSED_LIMIT = 3;
const SLOW_START_MS = 1500;
/** How often a device gets fresh idle-screen facts (the time zone offset, weather, next meeting). */
const IDLE_EVERY_MS = 5 * 60_000;

interface Waiting {
  text?: string;
  audio?: Uint8Array;
}
interface Call {
  id: string;
  socket: SocketLike;
  open: boolean;
  ended: boolean;
  /** Stops sending this conversation's cards to the device. */
  unwatch?: () => void;
}
interface Connection {
  owner: string;
  device: Device;
  ws: WebSocket;
  /** The phone link key last sent to this watch, until it says it saved it ("link.ok"). */
  linkKey?: string;
  call?: Call;
  starting?: Promise<void>;
  waiting: Waiting[];
  waitingBytes: number;
  alive: boolean;
  /** Checks in a row that found no sign of life. */
  missed: number;
  /** When the idle screen's facts (time, weather, next meeting) were last sent. */
  idleAt: number;
  /** Wi-Fi changes sent from the app, waiting for the watch's answer, by request id. */
  wifiAsks: Map<string, (answer: WifiChange) => void>;
  /** The wrist notice on this watch's screen now (the id it saw), until the person answers it. */
  noticeOn?: string;
  /** No new notice before this (a "Turned off" card is being read). */
  noticeHoldUntil?: number;
  /** When a gadget last asked Neddy to say something (one line a second at most). */
  gadgetSaidAt?: number;
  /** A gadget's line being sent to the watch (stopped when a newer one comes or a call starts). */
  gadgetVoice?: { stop: () => void };
}

/** What the watch needs from gadgets (gadgets/gadgets.ts): its list, the programs a part at a time, and where problems go. */
export interface WatchGadgetsLink {
  list(owner: string): Promise<unknown[]>;
  part(
    owner: string,
    id: string,
    version: number,
    part: number,
  ): Promise<{ hex: string; of: number } | undefined>;
  stopped(owner: string, id: string, version: number, what: string): Promise<void>;
  /** Older gadgets get their watch version (a few a day) once a watch connects. */
  ensure(owner: string): void;
  /** A gadget's line in Neddy's own call voice, as 16 kHz mono 16-bit samples (undefined when the voice isn't there). */
  say?(owner: string, text: string): Promise<Uint8Array | undefined>;
}

function frameBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

/**
 * Carries a device's voice: its websocket on one side, a conversation on the voice service on
 * the other, with nothing in between but a copy. The conversation starts when the button is first
 * held (the device stays connected all day for almost nothing), the words go on being the
 * person's own agent's through the same hand-overs, minutes and limits as any call, and a call
 * that ends on its own (quiet, the month's minutes, another call) just starts again at the next
 * press.
 */
export class DeviceBridge {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CHUNK_BYTES });
  private readonly connections = new Map<string, Connection>();
  /** Each watch's last report of its saved Wi-Fi names (memory only; a watch reports again each time it connects). */
  private readonly wifiLists = new Map<string, WatchWifi>();
  private wifiAskCount = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  /** The watch's key for its link to the person's phone (phone-links.ts); sent to it when it connects. */
  /** `phones`: how many phones are signed in for the link, so a watch with none never starts its Bluetooth for nothing. */
  private linkKeyFor?: (owner: string, deviceId: string) => Promise<LinkFacts>;
  private linkSent?: (owner: string, deviceId: string, key: string) => Promise<void>;
  onLinkKey(
    hook: (owner: string, deviceId: string) => Promise<LinkFacts>,
    sent?: (owner: string, deviceId: string, key: string) => Promise<void>,
  ) {
    this.linkKeyFor = hook;
    this.linkSent = sent;
  }
  /** Gadgets on the watch (owner, 2026-12-09): the list when it connects and whenever it changes; programs on request. */
  private gadgets?: WatchGadgetsLink;
  onGadgets(link: WatchGadgetsLink) {
    this.gadgets = link;
  }
  /** Sends a person's gadget list to each of their watches (a new gadget, a new version, a deletion). */
  gadgetsChanged(owner: string) {
    for (const connection of this.connections.values())
      if (connection.owner === owner) void this.pushGadgets(connection);
  }
  private async pushGadgets(connection: Connection) {
    if (!this.gadgets) return;
    try {
      const items = await this.gadgets.list(connection.owner);
      this.sendText(connection, { type: "gadgets", items });
    } catch {
      // The watch keeps the list it has; it hears again on the next change or connection.
    }
  }
  private async gadgetPart(connection: Connection, id: string, version: number, part: number) {
    const found = await this.gadgets
      ?.part(connection.owner, id, version, part)
      .catch(() => undefined);
    this.sendText(
      connection,
      found
        ? { type: "gadget.part", id, v: version, part, of: found.of, hex: found.hex }
        : { type: "gadget.part", id, v: version, part, gone: 1 },
    );
  }
  /** A gadget's w.say: the line in Neddy's voice, sent to the watch at the pace it plays (never during a call). */
  private async gadgetSay(connection: Connection, text: string) {
    if (!this.gadgets?.say || connection.call) return;
    const now = this.now();
    if (connection.gadgetSaidAt && now - connection.gadgetSaidAt < 800) return; // (the watch allows 1.2 s: room for jitter)
    connection.gadgetSaidAt = now;
    const pcm = await this.gadgets.say(connection.owner, text).catch(() => undefined);
    if (!pcm?.length || connection.call || connection.ws.readyState !== 1) return;
    connection.gadgetVoice?.stop();
    const CHUNK = 3200; // 100 ms
    let at = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
    connection.gadgetVoice = { stop };
    const send = () => {
      if (stopped || connection.call || connection.ws.readyState !== 1) return;
      // A little ahead to start (no gap at the beginning), then about as fast as it plays.
      for (let n = 0; n < (at === 0 ? 3 : 1) && at < pcm.length; n++, at += CHUNK)
        connection.ws.send(pcm.subarray(at, Math.min(at + CHUNK, pcm.length)), { binary: true });
      if (at < pcm.length) {
        timer = setTimeout(send, 90);
        timer.unref?.();
      } else if (connection.gadgetVoice?.stop === stop) connection.gadgetVoice = undefined;
    };
    send();
  }
  /** The alarms a watch keeps and rings itself (alarms.ts): sent when it connects and whenever they change. */
  private alarmsFor?: (owner: string) => Promise<unknown[]>;
  private alarmsSaved?: (owner: string, ids: string[]) => void;
  onAlarms(
    hook: (owner: string) => Promise<unknown[]>,
    saved?: (owner: string, ids: string[]) => void,
  ) {
    this.alarmsFor = hook;
    this.alarmsSaved = saved;
  }
  /** Whether any watch of theirs is connected now. */
  ownerOnline(owner: string) {
    for (const connection of this.connections.values()) if (connection.owner === owner) return true;
    return false;
  }
  /** Someone's alarms changed: every watch of theirs that is online gets the new list now (an asleep one on connecting). */
  refreshAlarms(owner: string) {
    for (const connection of this.connections.values())
      if (connection.owner === owner) this.sendAlarms(connection);
  }
  private sendAlarms(connection: Connection) {
    void this.alarmsFor?.(connection.owner)
      .then((list) => {
        if (this.connections.get(connection.device.id) !== connection) return;
        // Flat keys (i0 h0 m0 d0 a0 l0 …): the watch's JSON reader finds values by key and has no arrays.
        const flat: Record<string, unknown> = { type: "alarms", n: list.length };
        list.forEach((alarm, k) => {
          for (const [key, value] of Object.entries(alarm as Record<string, unknown>))
            flat[`${key === "at" ? "a" : key}${k}`] = value;
        });
        this.sendText(connection, flat);
      })
      .catch(() => undefined);
  }
  /** A phone was linked or removed in the app: every watch of that person that is online hears it now. */
  refreshLink(owner: string) {
    for (const connection of this.connections.values())
      if (connection.owner === owner) this.sendLink(connection);
  }
  private sendLink(connection: Connection) {
    void this.linkKeyFor?.(connection.owner, connection.device.id)
      .then((link) => {
        if (this.connections.get(connection.device.id) !== connection) return;
        this.sendText(connection, { type: "link", key: link.key, phones: link.phones });
        connection.linkKey = link.key; // (the old key is let go only once the watch says it saved this one: "link.ok")
      })
      .catch(() => undefined);
  }
  constructor(
    private readonly devices: Devices,
    private readonly voice: () => DeviceVoice | undefined,
    private readonly log: (line: string) => void = (line) => console.log(`[OpenMuse] ${line}`),
    private readonly now: () => number = Date.now,
    /** What the device's idle screen shows; best effort, the bridge works without it. */
    private readonly idle?: (
      owner: string,
      device: Device,
    ) => Promise<Record<string, unknown> | undefined>,
    /** Heads-ups on the wrist: what Neddy said first, kept for the watch until answered. */
    private readonly notices?: WristNotices,
  ) {
    notices?.onWaiting((owner) => {
      for (const connection of this.connections.values())
        if (connection.owner === owner) void this.offerNotice(connection);
    });
    // Answered anywhere (a watch, a voice, a heads-up in the app): every watch showing it drops it, and gets the next.
    notices?.onCleared((owner, wire) => {
      for (const connection of this.connections.values()) {
        if (connection.owner !== owner || connection.noticeOn !== wire) continue;
        connection.noticeOn = undefined;
        this.sendText(connection, { type: "notice.clear", id: wire });
        void this.offerNotice(connection);
      }
    });
    devices.onSettingsChanged((deviceId) => {
      const connection = this.connections.get(deviceId);
      if (connection) void this.pushIdle(connection);
      // Notices just turned off (or back on) for this watch: take its card off, or show what's waiting.
      if (connection) void this.tidyNotices(connection);
    });
    devices.onAction((deviceId, action) => {
      const connection = this.connections.get(deviceId);
      if (connection?.ws.readyState !== 1) return false;
      this.sendText(connection, { type: "device.do", ...action });
      this.log(
        `Asked a device to ${action.do}${action.do === "record" ? ` (${action.mode})` : ""}`,
      );
      return true;
    });
    devices.onWifi({
      list: (deviceId) => this.wifiList(deviceId),
      connected: (deviceId) => this.isConnected(deviceId),
      forget: (deviceId, name) => this.changeWifi(deviceId, { remove: name }),
    });
    devices.onRemoved((deviceId) => {
      this.wifiLists.delete(deviceId);
      const connection = this.connections.get(deviceId);
      if (connection) this.drop(connection, 4403, "removed");
    });
    // A device that vanished without saying goodbye (battery, Wi-Fi) is noticed and let go.
    this.timer = setInterval(() => {
      for (const connection of this.connections.values()) {
        // One missed check isn't enough (a busy device or a slow moment on Wi-Fi answers late, and each
        // reconnect costs the person several seconds); three in a row, about a minute, is.
        if (connection.alive) connection.missed = 0;
        else if (++connection.missed >= MISSED_LIMIT) {
          this.drop(connection, 4408, "no answer");
          continue;
        }
        if (this.now() - connection.idleAt >= IDLE_EVERY_MS) {
          void this.pushIdle(connection);
          void this.tidyNotices(connection);
        }
        connection.alive = false;
        try {
          connection.ws.ping();
        } catch {
          this.drop(connection, 4408, "no answer");
        }
      }
    }, PING_MS);
    this.timer.unref?.();
  }

  /** Wires the upgrade for the device path onto the api's http server. */
  attach(server: Server) {
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (request.url ?? "").split("?")[0];
      if (path !== DEVICE_AUDIO_PATH) return;
      void this.upgrade(request, socket, head);
    });
  }

  private refuse(socket: Duplex, status: number, message: string) {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => undefined);
    const header = request.headers.authorization ?? "";
    const token = /^Bearer (\S+)$/.exec(header)?.[1];
    // A failed lookup (the database busy for a moment) is a 503, not a 401: a 401 tells the watch it was removed.
    let found: Awaited<ReturnType<Devices["authenticate"]>>;
    try {
      found = await this.devices.authenticate(token);
    } catch {
      return this.refuse(socket, 503, "Service Unavailable");
    }
    if (!found) return this.refuse(socket, 401, "Unauthorized");
    this.wss.handleUpgrade(request, socket, head, (ws) => this.connected(ws, found));
  }

  private connected(ws: WebSocket, found: { owner: string; device: Device }) {
    const { owner, device } = found;
    // One connection per device: a new one replaces the old (the device came back).
    const previous = this.connections.get(device.id);
    if (previous) this.drop(previous, 4000, "replaced");
    const connection: Connection = {
      owner,
      device,
      ws,
      waiting: [],
      waitingBytes: 0,
      alive: true,
      missed: 0,
      idleAt: 0,
      wifiAsks: new Map(),
    };
    this.connections.set(device.id, connection);
    this.sendText(connection, {
      type: "hello",
      name: device.name,
      time: new Date(this.now()).toISOString(),
    });
    void this.devices.touch(owner, device).catch(() => undefined);
    // The key for its link to the phone (no Bluetooth pairing: the phone app gets the same key from the person's account).
    // Only ever sent here, on the watch's own signed-in connection.
    this.sendLink(connection);
    this.sendAlarms(connection);
    void this.pushIdle(connection);
    void this.pushGadgets(connection);
    this.gadgets?.ensure(owner);
    // What Neddy said while the watch slept (Wi-Fi off) shows now that it's awake, and anything it still
    // shows from before that was answered elsewhere or ran out meanwhile goes (notice.sync names the current one).
    void this.syncNotice(connection);
    ws.on("pong", () => {
      connection.alive = true;
    });
    // The device's own keep-alive pings count too.
    ws.on("ping", () => {
      connection.alive = true;
    });
    ws.on("message", (data, isBinary) => {
      connection.alive = true;
      if (isBinary) this.fromAudio(connection, frameBytes(data));
      else this.fromText(connection, frameBytes(data));
    });
    this.log(`Device ${device.name} connected`);
    ws.on("close", (code, reason) => {
      // Says who ended it: the device itself (1000-1006, 1009...) or this server (4000 replaced, 4403 removed, 4408 no answer).
      const why = reason?.length ? ` ${reason.toString("utf8").slice(0, 40)}` : "";
      this.log(`Device ${device.name} disconnected (code ${code}${why})`);
      this.gone(connection);
    });
    ws.on("error", () => this.gone(connection));
  }

  /** On connecting: tells the watch which notice is current ("" for none), so a stale one goes, then offers it. */
  private async syncNotice(connection: Connection) {
    if (!this.notices) return;
    try {
      const notice = await this.notices.next(connection.owner);
      const on = notice && (await this.noticesOn(connection)) ? wireId(notice) : "";
      if (this.connections.get(connection.device.id) !== connection) return;
      this.sendText(connection, { type: "notice.sync", id: on });
    } catch {
      // Best effort.
    }
    void this.offerNotice(connection);
  }
  /** The watch's own switches (Notices on, its chime), read fresh: the person may have just changed them. */
  private async noticeSettings(connection: Connection) {
    const device = await this.devices
      .get(connection.owner, connection.device.id)
      .catch(() => undefined);
    return settingsOf(device ?? connection.device);
  }
  private async noticesOn(connection: Connection) {
    return (await this.noticeSettings(connection)).notices;
  }
  /**
   * Shows the next wrist notice on this watch, unless it's in a conversation (it waits until the call
   * ends), already showing one (one at a time; the next comes after an answer), or has notices off. Never throws.
   */
  private async offerNotice(connection: Connection) {
    if (!this.notices || connection.noticeOn) return;
    if (connection.call && !connection.call.ended) return;
    if (connection.noticeHoldUntil && this.now() < connection.noticeHoldUntil) return;
    try {
      const settings = await this.noticeSettings(connection);
      if (!settings.notices) return;
      const notice = await this.notices.next(connection.owner);
      if (
        !notice ||
        connection.noticeOn ||
        this.connections.get(connection.device.id) !== connection
      )
        return;
      connection.noticeOn = wireId(notice);
      const first = await this.notices.shown(connection.owner, notice.id);
      const card = await this.notices.card(connection.owner, notice, first, settings.noticeChime);
      if (this.connections.get(connection.device.id) !== connection) return;
      this.sendText(connection, card);
    } catch {
      // Best effort: the phone and the bell still have it.
    }
  }
  /** The person tapped it away, chose Later or Not useful on a watch: every watch drops it (onCleared), and the next one shows. */
  private async answerNotice(connection: Connection, wire: string, action: WristAction) {
    if (!this.notices) return;
    let answered = false;
    // Not useful may stop a kind: hold the next notice until that's known, so a "Turned off" card can be read first.
    if (action === "not_useful") connection.noticeHoldUntil = this.now() + 3000;
    try {
      const result = await this.notices.answer(connection.owner, wire, action);
      answered = Boolean(result);
      if (result?.stopped && this.connections.get(connection.device.id) === connection) {
        // Said on the watch, so the watch says what it did (there's no Undo there): six seconds, then the next notice.
        connection.noticeHoldUntil = this.now() + 6000;
        this.sendText(connection, {
          type: "card",
          ...deviceWire({
            kind: "fact",
            label: result.stopped.how === "off" ? "Turned off" : "Paused for now",
            value: plainForDevice(result.stopped.short, 18),
            sub:
              result.stopped.how === "off"
                ? "Say: turn that heads-up back on"
                : plainForDevice(`Say: turn ${result.stopped.short.toLowerCase()} back on`, 44),
          }),
        });
      }
    } catch {
      // The watch already took it off its screen; a failure here only means it may come back.
    }
    if (connection.noticeHoldUntil) {
      const wait = Math.max(0, connection.noticeHoldUntil - this.now());
      setTimeout(() => {
        connection.noticeHoldUntil = undefined;
        void this.offerNotice(connection);
      }, wait).unref();
    }
    // An answer to one that was already answered (or an earlier round of it): this watch is free for the next.
    if (!answered && connection.noticeOn === wire) {
      connection.noticeOn = undefined;
      void this.offerNotice(connection);
    }
  }
  /**
   * Every few minutes: expired notices are marked, and a watch whose notice is no longer current (it ran out, or
   * was answered somewhere this connection didn't hear about) drops it; one put off with Later comes back.
   */
  private async tidyNotices(connection: Connection) {
    if (!this.notices) return;
    try {
      await this.notices.expired(connection.owner);
      const on = connection.noticeOn;
      if (
        on &&
        !(await this.notices.isCurrent(connection.owner, on)) &&
        connection.noticeOn === on
      ) {
        this.sendText(connection, { type: "notice.clear", id: on });
        connection.noticeOn = undefined;
      }
      if (on && connection.noticeOn === on && !(await this.noticesOn(connection))) {
        this.sendText(connection, { type: "notice.clear", id: on }); // notices were just turned off for this watch
        connection.noticeOn = undefined;
        // Not on their watch any more (a call isn't told it is), unless another of their watches still shows it.
        if (
          ![...this.connections.values()].some(
            (other) => other.owner === connection.owner && other.noticeOn === on,
          )
        )
          await this.notices.unshow(connection.owner, on);
      }
    } catch {
      // Best effort.
    }
    void this.offerNotice(connection);
  }

  /** Sends the idle screen's facts (and settings), fresh. Never throws: a device without them just shows less. */
  private async pushIdle(connection: Connection) {
    if (!this.idle) return;
    connection.idleAt = this.now();
    try {
      const fresh =
        (await this.devices.get(connection.owner, connection.device.id)) ?? connection.device;
      const info = await this.idle(connection.owner, fresh);
      if (info && this.connections.get(connection.device.id) === connection)
        this.sendText(connection, info);
    } catch {
      // Best effort.
    }
  }

  private sendText(connection: Connection, event: Record<string, unknown>) {
    if (connection.ws.readyState === 1) connection.ws.send(JSON.stringify(event));
  }

  private fromText(connection: Connection, bytes: Uint8Array) {
    let event: {
      type?: unknown;
      firmware?: unknown;
      key?: unknown;
      value?: unknown;
      battery?: unknown;
      mv?: unknown;
      charging?: unknown;
      usb?: unknown;
      rssi?: unknown;
      up?: unknown;
      connects?: unknown;
      saver?: unknown;
      nap?: unknown;
      rej?: unknown;
      rest?: unknown;
      restMin?: unknown;
      restLast?: unknown;
      restWhy?: unknown;
      skew?: unknown;
      alarms?: unknown;
      via?: unknown;
      phone?: unknown;
      id?: unknown;
      action?: unknown;
    };
    try {
      event = JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      return;
    }
    const type = typeof event.type === "string" ? event.type : "";
    if (!FROM_DEVICE.has(type)) return;
    if (type === "ping") return this.sendText(connection, { type: "pong" });
    if (type === "gadget.get") {
      const g = event as { id?: unknown; v?: unknown; part?: unknown };
      const id = typeof g.id === "string" && /^[0-9a-f]{8,20}$/.test(g.id) ? g.id : "";
      const v = typeof g.v === "number" ? g.v : -1;
      const part = typeof g.part === "number" ? g.part : -1;
      if (id && v >= 0 && part >= 0 && part < 64) void this.gadgetPart(connection, id, v, part);
      return;
    }
    if (type === "gadget.say") {
      const text =
        typeof (event as { text?: unknown }).text === "string"
          ? String((event as { text: string }).text)
              .slice(0, 200)
              .trim()
          : "";
      if (text) void this.gadgetSay(connection, text);
      return;
    }
    if (type === "gadget.say.stop") {
      connection.gadgetVoice?.stop(); // the gadget closed: its line stops too
      connection.gadgetVoice = undefined;
      return;
    }
    if (type === "gadget.problem") {
      const g = event as { id?: unknown; v?: unknown; what?: unknown };
      const id = typeof g.id === "string" && /^[0-9a-f]{8,20}$/.test(g.id) ? g.id : "";
      if (id && typeof g.v === "number" && typeof g.what === "string")
        void this.gadgets?.stopped(connection.owner, id, g.v, g.what).catch(() => undefined);
      return;
    }
    if (type === "link.ok") {
      // The watch saved its phone link key (it says the key's id): the key before it can stop working.
      const key = connection.linkKey;
      const id = typeof event.id === "string" ? event.id : "";
      if (
        key &&
        id === createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 12)
      )
        void this.linkSent?.(connection.owner, connection.device.id, key)?.catch(() => undefined);
      return;
    }
    if (type === "device.notice") {
      const id = typeof event.id === "string" ? event.id.slice(0, 32) : "";
      const action = event.action;
      if (id && (action === "dismiss" || action === "later" || action === "not_useful"))
        void this.answerNotice(connection, id, action);
      return;
    }
    if (type === "device.info") {
      if (typeof event.firmware === "string")
        void this.devices
          .touch(connection.owner, connection.device, event.firmware)
          .catch(() => undefined);
      return;
    }
    if (type === "alarms.ok") {
      // The watch saved its alarms: which ones it now keeps (so the app and the agent can say it has them).
      const ids =
        typeof (event as { ids?: unknown }).ids === "string"
          ? String((event as { ids: string }).ids)
          : "";
      this.alarmsSaved?.(
        connection.owner,
        ids
          .split(",")
          .filter((id) => /^[a-zA-Z0-9]{1,12}$/.test(id))
          .slice(0, 20),
      );
      return;
    }
    if (type === "device.status") {
      // The watch's own report (every few minutes): kept in memory and written to the log, so its battery can be followed from here.
      const num = (value: unknown, low: number, high: number) =>
        typeof value === "number" && Number.isFinite(value) && value >= low && value <= high
          ? Math.round(value)
          : null;
      const status = {
        battery: num(event.battery, 0, 100),
        millivolts: num(event.mv, 0, 6000),
        charging: event.charging === 1,
        usb: event.usb === 1,
        wifiDbm: num(event.rssi, -120, 0),
        upSeconds: num(event.up, 0, 10_000_000) ?? 0,
        connects: num(event.connects, 0, 100_000) ?? 0,
        saver: event.saver === 1,
        napPct: num(event.nap, 0, 100),
        napRefused: num(event.rej, 0, 10_000_000),
        deepRests: num(event.rest, 0, 10_000_000),
        clockSkew: num(event.skew, -1_000_000, 1_000_000),
        alarmsOnWatch: num(event.alarms, 0, 100),
        deepRestMinutes: num(event.restMin, 0, 100_000_000),
        lastRestSeconds: num(event.restLast, 0, 100_000_000),
        lastRestWoke: restWoke(event.restWhy),
        viaPhone: event.via === "phone",
        phoneLinked: event.phone === 1 || event.via === "phone",
      };
      this.devices.setStatus(connection.device.id, status);
      this.log(
        `Device ${connection.device.name} status: battery ${status.battery ?? "none"}%${status.millivolts ? ` ${status.millivolts} mV` : ""} ${status.charging ? "charging" : status.usb ? "plugged in" : "on battery"}, ${status.viaPhone ? "through the phone" : `Wi-Fi ${status.wifiDbm ?? "?"} dBm`}, up ${Math.round(status.upSeconds / 60)} min, connects ${status.connects}, saver ${status.saver ? "on" : "off"}${status.napPct === null ? "" : `, slept ${status.napPct}% of its last Wi-Fi-off stretch (${status.napRefused ?? 0} refused)`}${status.deepRests ? `, ${status.deepRests} deep rests (${status.deepRestMinutes ?? 0} min)` : ""}${status.lastRestWoke ? `, the last lasted ${restLength(status.lastRestSeconds ?? 0)} and ended by the ${status.lastRestWoke}` : ""}${status.clockSkew ? `, clock off by up to ${status.clockSkew} s` : ""}${status.alarmsOnWatch ? `, ${status.alarmsOnWatch} alarms kept` : ""}`,
      );
      return;
    }
    if (type === "wifi.saved") {
      // The watch's saved Wi-Fi names: on connecting, and as the answer to a change made in the app.
      const raw = event as { id?: unknown; ok?: unknown; nets?: unknown; now?: unknown };
      const networks = (typeof raw.nets === "string" && raw.nets ? raw.nets.split(",") : [])
        .map(fromHex)
        .filter((name): name is string => Boolean(name))
        .slice(0, 5);
      const inUse = fromHex(raw.now) || null;
      const list = { networks, inUse };
      this.wifiLists.set(connection.device.id, list);
      const id = typeof raw.id === "string" ? raw.id : "";
      const answer = id ? connection.wifiAsks.get(id) : undefined;
      if (answer) {
        connection.wifiAsks.delete(id);
        answer(raw.ok === 1 ? { status: "saved", ...list } : { status: "refused" });
      }
      return;
    }
    if (type === "device.setting") {
      // The person changed something on the watch itself (its menu): keep it, so voice and the watch agree.
      if (event.key === "animation" && typeof event.value === "number") {
        const level = ANIMATION_LEVELS[Math.max(0, Math.min(2, Math.round(event.value)))];
        if (level)
          void this.devices
            .setSettings(connection.owner, connection.device.id, { animation: level })
            .catch(() => undefined);
      }
      if (event.key === "volume" && typeof event.value === "number") {
        void this.devices
          .setSettings(connection.owner, connection.device.id, {
            volume: Math.max(0, Math.min(100, Math.round(event.value))),
          })
          .catch(() => undefined);
      }
      const save = (patch: Partial<DeviceSettings>) =>
        void this.devices
          .setSettings(connection.owner, connection.device.id, patch)
          .catch(() => undefined);
      const value =
        typeof event.value === "number" && Number.isFinite(event.value)
          ? Math.round(event.value)
          : undefined;
      if (value !== undefined) {
        if (event.key === "brightness") save({ brightness: Math.max(10, Math.min(100, value)) });
        // Dim after: seconds of quiet, or 0 for never (the watch's "Never" turns dimming off).
        if (event.key === "dimAfter")
          save(value > 0 ? { dim: true, dimAfter: Math.min(3600, value) } : { dim: false });
        if (event.key === "screenOffAfter")
          save({ screenOffAfter: Math.max(0, Math.min(3600, value)) });
        if (event.key === "accent" && WATCH_ACCENTS[value]) save({ accent: WATCH_ACCENTS[value] });
        if (event.key === "batterySaver") save({ batterySaver: value !== 0 });
        if (event.key === "raiseToWake") save({ raiseToWake: value !== 0 });
        if (event.key === "autoRotate") save({ autoRotate: value !== 0 });
        if (event.key === "phoneOnly") save({ phoneOnly: value !== 0 });
        if (event.key === "doublePress" && DOUBLE_PRESS[value])
          save({ doublePress: DOUBLE_PRESS[value] });
      }
      if (event.key === "face" && typeof event.value === "number") {
        const face = FACES[Math.max(0, Math.min(FACES.length - 1, Math.round(event.value)))];
        if (face)
          void this.devices
            .setSettings(connection.owner, connection.device.id, { face })
            .catch(() => undefined);
      }
      return;
    }
    if (type === "ptt.start" && !connection.call && !connection.starting)
      connection.starting = this.startCall(connection).finally(() => {
        connection.starting = undefined;
      });
    // The press that ended while no conversation exists has nothing to end.
    if (!connection.call && !connection.starting) return;
    this.toVoice(connection, { text: JSON.stringify({ type }) });
  }

  private fromAudio(connection: Connection, bytes: Uint8Array) {
    // Audio belongs to a press; with no conversation and none starting, it's stray.
    if (!connection.call && !connection.starting) return;
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CHUNK_BYTES) return;
    this.toVoice(connection, { audio: bytes });
  }

  /** Straight through when the voice socket is open; held (briefly) until it is. */
  private toVoice(connection: Connection, item: Waiting) {
    const call = connection.call;
    if (call?.open && !call.ended) {
      try {
        call.socket.send(item.text ?? (item.audio as Uint8Array));
      } catch {
        // The voice socket just closed; the close handler tells the device.
      }
      return;
    }
    connection.waiting.push(item);
    connection.waitingBytes += item.audio?.byteLength ?? 0;
    while (connection.waitingBytes > MAX_WAITING_BYTES) {
      const dropped = connection.waiting.findIndex((entry) => entry.audio);
      if (dropped < 0) break;
      connection.waitingBytes -= connection.waiting[dropped]?.audio?.byteLength ?? 0;
      connection.waiting.splice(dropped, 1);
    }
  }

  private async startCall(connection: Connection) {
    const voice = this.voice();
    const began = this.now();
    try {
      if (!voice || !(await voice.available(connection.owner)))
        throw new AppError(
          "Talking isn’t switched on yet. Ask whoever looks after your Neddy to turn it on.",
          503,
        );
      const { sessionId } = await voice.start(connection.owner, undefined, undefined, {
        device: true,
      });
      // The device went away while the voice was being set up.
      if (connection.ws.readyState !== 1) {
        void voice.end(connection.owner, sessionId, "ended").catch(() => undefined);
        return;
      }
      const socket = voice.audioSocket(connection.owner, sessionId);
      const call: Call = { id: sessionId, socket, open: false, ended: false };
      connection.call = call;
      connection.gadgetVoice?.stop(); // (a gadget's line never talks over a call)
      // The weather (and any other card) the agent looks up while they talk: drawn on the device's screen.
      call.unwatch = voice.watchCards?.(connection.owner, sessionId, (card) =>
        this.sendText(connection, { type: "card", ...deviceWire(card) }),
      );
      const opened = () => {
        if (call.open) return;
        call.open = true;
        const took = this.now() - began;
        this.log(
          `Device call for ${connection.device.name} ready in ${took} ms${took > SLOW_START_MS ? " (slow)" : ""}`,
        );
        const waiting = connection.waiting;
        connection.waiting = [];
        connection.waitingBytes = 0;
        for (const item of waiting) this.toVoice(connection, item);
      };
      socket.addEventListener("open", opened);
      if (socket.readyState === 1) opened();
      socket.addEventListener("message", (event) => {
        const data = event.data;
        if (typeof data === "string") {
          try {
            if ((JSON.parse(data) as { type?: string }).type === "session.closed") {
              call.ended = true;
              void this.offerNotice(connection);
            }
          } catch {
            // Not an event; the device ignores it as well.
          }
          if (connection.ws.readyState === 1) connection.ws.send(data);
        } else if (connection.ws.readyState === 1) {
          const audio = data instanceof ArrayBuffer ? new Uint8Array(data) : (data as Uint8Array);
          connection.ws.send(audio, { binary: true });
        }
      });
      const lost = () => {
        call.unwatch?.();
        if (connection.call !== call) return;
        connection.call = undefined;
        if (!call.ended) {
          call.ended = true;
          this.sendText(connection, { type: "session.closed", reason: "connection_lost" });
        }
        void this.offerNotice(connection);
      };
      socket.addEventListener("close", lost);
      socket.addEventListener("error", lost);
    } catch (error) {
      connection.waiting = [];
      connection.waitingBytes = 0;
      const message =
        error instanceof AppError
          ? error.message
          : "Couldn’t start talking just now. Try again in a moment.";
      this.log(`Device call for ${connection.device.name} didn’t start: ${message}`);
      this.sendText(connection, {
        type: "error",
        code: error instanceof AppError ? error.status : 500,
        message,
      });
    }
  }

  /** The device's connection ended: its conversation does too. */
  private gone(connection: Connection) {
    if (this.connections.get(connection.device.id) === connection)
      this.connections.delete(connection.device.id);
    // A change sent just before the connection went may or may not have been saved: the app says the watch didn't answer.
    for (const answer of connection.wifiAsks.values()) answer({ status: "no_answer" });
    connection.wifiAsks.clear();
    const call = connection.call;
    connection.call = undefined;
    call?.unwatch?.();
    if (call && !call.ended) {
      call.ended = true;
      try {
        call.socket.send(JSON.stringify({ type: "session.close" }));
      } catch {
        // Already closed.
      }
      try {
        call.socket.close();
      } catch {
        // Already closed.
      }
      void this.voice()
        ?.end(connection.owner, call.id, "ended")
        .catch(() => undefined);
    }
  }

  private drop(connection: Connection, code: number, reason: string) {
    this.log(`Device ${connection.device.name} ended by this server (${code} ${reason})`);
    try {
      connection.ws.close(code, reason);
    } catch {
      // Closing anyway.
    }
    this.gone(connection);
    // A stuck socket is cut rather than waited for.
    setTimeout(() => connection.ws.terminate(), 2000).unref?.();
  }

  /** The Wi-Fi names a watch last reported, or null when it never has (older watch software, or not connected since the server started). */
  wifiList(deviceId: string): WatchWifi | null {
    return this.wifiLists.get(deviceId) ?? null;
  }

  /**
   * Saves a Wi-Fi on a connected watch, or removes one, from the app. The watch only saves it (it can't try it without leaving the
   * network it's on) and answers with its saved names. Nothing is kept here but those names; the password goes straight through.
   */
  changeWifi(
    deviceId: string,
    change: { add: { name: string; password: string } } | { remove: string },
  ): Promise<WifiChange> {
    const connection = this.connections.get(deviceId);
    if (connection?.ws.readyState !== 1) return Promise.resolve({ status: "offline" });
    if ("remove" in change && !this.wifiLists.get(deviceId)?.networks.includes(change.remove))
      return Promise.resolve({ status: "not_found" });
    const id = `w${++this.wifiAskCount}`;
    return new Promise<WifiChange>((resolve) => {
      const timer = setTimeout(() => {
        connection.wifiAsks.delete(id);
        resolve({ status: "no_answer" });
      }, WIFI_ANSWER_MS);
      timer.unref?.();
      connection.wifiAsks.set(id, (answer) => {
        clearTimeout(timer);
        this.log(
          `Device ${connection.device.name}: a Wi-Fi ${"add" in change ? "saved" : "removed"} from the app, ${answer.status}${answer.status === "saved" ? ` (${answer.networks.length} saved)` : ""}`,
        );
        resolve(answer);
      });
      this.sendText(
        connection,
        "add" in change
          ? {
              type: "wifi.add",
              id,
              ssid: toHex(change.add.name),
              pass: toHex(change.add.password),
            }
          : { type: "wifi.remove", id, ssid: toHex(change.remove) },
      );
    });
  }

  /** Whether a device is connected now (for the app's list). */
  isConnected(deviceId: string) {
    return this.connections.has(deviceId);
  }

  stop() {
    clearInterval(this.timer);
    for (const connection of [...this.connections.values()])
      this.drop(connection, 1001, "shutdown");
    this.wss.close();
  }
}
