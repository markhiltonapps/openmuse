import { createHash, randomBytes } from "node:crypto";
import type { Store } from "./db.ts";
import type { Devices } from "./devices.ts";
import { AppError } from "./errors.ts";

/**
 * The watch's link to the person's phone, by their Neddy account (owner, 2026-12-08: "idiot-proof and seamless").
 *
 * There is no Bluetooth pairing any more. Each watch has a secret link key, made here and given to the watch over its
 * own signed-in connection (the websocket's hello). The phone app gets the same key once it is signed in to the
 * person's account, which takes one tap: the Neddy app makes a one-time link (`createCode`), the phone app claims it
 * (`claim`) and gets a phone credential, and with that it can always fetch its watches and their keys (`watches`).
 * Over Bluetooth the watch and the app prove to each other that they hold the same key, then encrypt everything with
 * a key made fresh for that connection (docs/WATCH-BLUETOOTH-PLAN.md, "Version 2"). Nothing can break on one side only:
 * the key lives here, and either side can fetch it again.
 */

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const PHONE_TOKEN = /^phn_[\w-]{40,64}$/;
const CODE = /^[\w-]{20,64}$/;
const CODE_MINUTES = 15;
const CODES_PER_HOUR = 10;
const MAX_PHONES = 5;

interface LinkKey {
  id: string; // the watch's device id
  key: string; // 32 bytes, hex
  createdAt: string;
  /** The key the watch still holds after a new one was made, until the new one has reached it (its phones keep working meanwhile). */
  previousKey?: string;
}
interface LinkCode {
  id: string; // hash of the code
  owner: string;
  expiresAt: string;
}
interface PhoneToken {
  id: string; // hash of the token
  owner: string;
  phoneId: string;
}
export interface LinkedPhone {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** The short id a watch advertises and says in its hello over Bluetooth: the first 6 bytes of SHA-256 of its key, as hex. */
export function linkIdOf(key: string) {
  return createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 12);
}

export class PhoneLinks {
  private readonly made = new Map<string, number[]>();
  private changed: (owner: string) => void = () => undefined;
  /** Called after a phone is linked or removed (the watches online are told at once). */
  onChange(hook: (owner: string) => void) {
    this.changed = hook;
  }
  constructor(
    private readonly db: Store,
    private readonly devices: Devices,
    private readonly now: () => number = Date.now,
  ) {}

  /** A watch's link key, made the first time it's asked for. */
  async linkKey(owner: string, deviceId: string) {
    const found = await this.db.get<LinkKey>(owner, "device-link-keys", deviceId);
    if (found && /^[0-9a-f]{64}$/.test(found.key)) return found.key;
    const key = randomBytes(32).toString("hex");
    await this.db.put(owner, "device-link-keys", {
      id: deviceId,
      key,
      createdAt: new Date(this.now()).toISOString(),
    } satisfies LinkKey);
    return key;
  }

  /** What a watch is told when it connects: its key, and whether any phone is linked to use it. */
  async linkFor(owner: string, deviceId: string) {
    return { key: await this.linkKey(owner, deviceId), phones: (await this.phones(owner)).length };
  }

  /**
   * A new key for a watch. The one it holds stays valid for its phones as `previousKey` until the new one has reached the watch
   * (`delivered`): a watch that's offline now may only get back online through one of those phones.
   */
  private async rotate(owner: string, deviceId: string) {
    const found = await this.db.get<LinkKey>(owner, "device-link-keys", deviceId);
    if (!found) return;
    await this.db.put(owner, "device-link-keys", {
      id: deviceId,
      key: randomBytes(32).toString("hex"),
      createdAt: new Date(this.now()).toISOString(),
      // Still waiting for an earlier new key to arrive: the watch holds the one before that.
      previousKey: found.previousKey ?? found.key,
    } satisfies LinkKey);
  }

  /** The watch's own connection has carried `key` to it: the key before it stops working. */
  async delivered(owner: string, deviceId: string, key: string) {
    const found = await this.db.get<LinkKey>(owner, "device-link-keys", deviceId);
    if (!found?.previousKey || found.key !== key) return;
    const { previousKey: _gone, ...rest } = found;
    await this.db.put(owner, "device-link-keys", rest satisfies LinkKey);
  }

  /** A one-time link for the phone app (good for 15 minutes, used once). */
  async createCode(owner: string) {
    const cutoff = this.now() - 3_600_000;
    const recent = (this.made.get(owner) ?? []).filter((at) => at > cutoff);
    if (recent.length >= CODES_PER_HOUR)
      throw new AppError(
        "Too many phone links were made just now. Wait a little and try again.",
        429,
      );
    recent.push(this.now());
    this.made.set(owner, recent);
    const code = randomBytes(24).toString("base64url");
    const expiresAt = new Date(this.now() + CODE_MINUTES * 60_000).toISOString();
    await this.db.put("system", "phone-link-codes", {
      id: hash(code),
      owner,
      expiresAt,
    } satisfies LinkCode);
    return { code, expiresAt };
  }

  /** The phone app claims a one-time link: it's given its own credential (shown once, kept only as a hash here). */
  async claim(code: string, name = "Android phone") {
    if (!CODE.test(code))
      throw new AppError("That link isn’t valid. Make a new one in the Neddy app.", 400);
    const found = await this.db.get<LinkCode>("system", "phone-link-codes", hash(code));
    if (!found)
      throw new AppError(
        "That link was already used or has run out. Make a new one in the Neddy app.",
        404,
      );
    await this.db.remove("system", "phone-link-codes", found.id);
    if (Date.parse(found.expiresAt) <= this.now())
      throw new AppError("That link has run out. Make a new one in the Neddy app.", 404);
    const phones = await this.phones(found.owner);
    // The oldest phone goes when there are too many (a phone that was replaced and never removed).
    for (const old of phones.slice(0, Math.max(0, phones.length - MAX_PHONES + 1)))
      await this.remove(found.owner, old.id);
    const phoneId = randomBytes(9).toString("base64url");
    const token = `phn_${randomBytes(33).toString("base64url")}`;
    const createdAt = new Date(this.now()).toISOString();
    await this.db.put("system", "phone-tokens", {
      id: hash(token),
      owner: found.owner,
      phoneId,
    } satisfies PhoneToken);
    await this.db.put(found.owner, "phones", {
      id: phoneId,
      name: name.trim().slice(0, 40) || "Android phone",
      createdAt,
      tokenHash: hash(token),
    });
    this.changed(found.owner);
    return { token };
  }

  /** Who a phone credential belongs to, or nothing. */
  async authenticate(token: string | undefined) {
    if (!token || !PHONE_TOKEN.test(token)) return null;
    const found = await this.db.get<PhoneToken>("system", "phone-tokens", hash(token));
    if (!found) return null;
    const phone = await this.db.get<LinkedPhone & { tokenHash: string }>(
      found.owner,
      "phones",
      found.phoneId,
    );
    if (!phone) return null;
    const last = phone.lastUsedAt ? Date.parse(phone.lastUsedAt) : 0;
    if (this.now() - last > 3_600_000)
      await this.db.put(found.owner, "phones", {
        ...phone,
        lastUsedAt: new Date(this.now()).toISOString(),
      });
    return { owner: found.owner, phoneId: found.phoneId };
  }

  /** The phone app unlinking itself (its own Unlink this phone): the same as Unlink in the Neddy app. */
  async removeSelf(token: string | undefined) {
    const phone = await this.authenticate(token);
    if (!phone) return { removed: false };
    return this.remove(phone.owner, phone.phoneId);
  }

  /** The person's watches, with what the phone app needs to link to each. */
  async watches(owner: string) {
    const list = await this.devices.list(owner);
    return Promise.all(
      list.map(async (device) => {
        const key = await this.linkKey(owner, device.id);
        const found = await this.db.get<LinkKey>(owner, "device-link-keys", device.id);
        const previous = found?.previousKey;
        return {
          id: device.id,
          name: device.name,
          linkId: linkIdOf(key),
          key,
          // The key the watch may still hold (a new one hasn't reached it yet): the phone answers a hello with either.
          ...(previous ? { previous: { linkId: linkIdOf(previous), key: previous } } : {}),
        };
      }),
    );
  }

  /** The phones signed in for the watch link (oldest first), without their secrets. */
  async phones(owner: string): Promise<LinkedPhone[]> {
    const list = await this.db.list<LinkedPhone & { tokenHash?: string }>(owner, "phones");
    return list
      .map(({ tokenHash: _secret, ...phone }) => phone)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Signs a phone out: its credential stops working at once (its app says so and asks to be linked again). */
  async remove(owner: string, phoneId: string) {
    const phone = await this.db.get<LinkedPhone & { tokenHash: string }>(owner, "phones", phoneId);
    if (!phone) throw new AppError("That phone isn’t linked any more.", 404);
    await this.db.remove("system", "phone-tokens", phone.tokenHash);
    await this.db.remove(owner, "phones", phoneId);
    // The removed phone still holds the watches' keys, so every watch gets a new one (sent at once to a watch that's online,
    // and the next time it connects otherwise). Phones still linked fetch the new key when the watch's id changes.
    for (const device of await this.devices.list(owner)) await this.rotate(owner, device.id);
    this.changed(owner);
    return { removed: true };
  }
}
