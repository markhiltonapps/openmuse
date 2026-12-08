import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createStore } from "../apps/server/src/db.ts";
import { DeviceBridge } from "../apps/server/src/device-socket.ts";
import { Devices, pairClaimSchema } from "../apps/server/src/devices.ts";
import { AppError } from "../apps/server/src/errors.ts";
import { linkIdOf, PhoneLinks } from "../apps/server/src/phone-links.ts";

async function pair(devices: Devices, owner: string, name = "Desk") {
  const started = await devices.start("Waveshare ESP32-S3 AMOLED 1.75C", "1.2.3.4");
  await devices.claim(owner, pairClaimSchema.parse({ code: started.code, name }));
  const polled = await devices.poll(started.pollToken);
  return { token: (polled as { token: string }).token };
}

const isStatus = (status: number) => (error: unknown) =>
  error instanceof AppError && error.status === status;

test("a phone signs in with a one-time link and gets its watches' keys", async () => {
  const db = await createStore();
  let clock = Date.parse("2026-12-08T12:00:00Z");
  const devices = new Devices(db, () => clock);
  const links = new PhoneLinks(db, devices, () => clock);
  await pair(devices, "local-us", "Round watch");
  await pair(devices, "someone-else", "Their watch");

  const { code } = await links.createCode("local-us");
  const { token } = await links.claim(code, "Pixel 8");
  assert.match(token, /^phn_[\w-]{40,64}$/);
  // Used once: the same link can't sign in a second phone.
  await assert.rejects(links.claim(code), isStatus(404));

  const who = await links.authenticate(token);
  assert.equal(who?.owner, "local-us");
  assert.equal(await links.authenticate(`${token}x`), null);
  assert.equal(await links.authenticate("dev_nope"), null);
  assert.equal(await links.authenticate(undefined), null);

  const watches = await links.watches("local-us");
  assert.equal(watches.length, 1);
  assert.equal(watches[0]?.name, "Round watch");
  assert.match(watches[0]?.key ?? "", /^[0-9a-f]{64}$/);
  assert.equal(watches[0]?.linkId, linkIdOf(watches[0]?.key ?? ""));
  assert.match(watches[0]?.linkId ?? "", /^[0-9a-f]{12}$/);
  // The key is the same every time it's asked for (the watch and the phone must agree).
  assert.equal(await links.linkKey("local-us", watches[0]?.id ?? ""), watches[0]?.key);
  // Another person's watch isn't in the list.
  assert.ok(!JSON.stringify(watches).includes("Their watch"));

  // The phone credential is kept only as a hash.
  for (const kind of ["phone-tokens", "phones", "phone-link-codes"])
    assert.ok(!JSON.stringify(await db.scan(kind)).includes(token), `${kind} holds the token`);
  // The phones list never shows a secret.
  const phones = await links.phones("local-us");
  assert.equal(phones.length, 1);
  assert.equal(phones[0]?.name, "Pixel 8");
  assert.ok(!("tokenHash" in (phones[0] ?? {})));

  // Removing the phone signs it out at once, and the watch gets a new key (the removed phone's copy no longer works).
  const keyBefore = watches[0]?.key;
  await links.remove("local-us", phones[0]?.id ?? "");
  assert.equal(await links.authenticate(token), null);
  assert.notEqual(await links.linkKey("local-us", watches[0]?.id ?? ""), keyBefore);
  await assert.rejects(links.remove("local-us", phones[0]?.id ?? ""), isStatus(404));

  // A phone unlinked while the watch is offline: the watch still holds the old key, so the phones still linked can still answer it
  // (the old id and key come too) until the new key has reached the watch over its own connection.
  const keep = await links.claim((await links.createCode("local-us")).code, "Kept phone");
  const gone = await links.claim((await links.createCode("local-us")).code, "Gone phone");
  const held = await links.linkKey("local-us", watches[0]?.id ?? "");
  await links.delivered("local-us", watches[0]?.id ?? "", held); // (the watch was online when the first phone was unlinked)
  assert.equal((await links.watches("local-us"))[0]?.previous, undefined);
  const goneId = (await links.phones("local-us")).find((p) => p.name === "Gone phone")?.id ?? "";
  await links.remove("local-us", goneId);
  const [afterRemove] = await links.watches("local-us");
  assert.notEqual(afterRemove?.key, held);
  assert.deepEqual(afterRemove?.previous, { linkId: linkIdOf(held), key: held });
  assert.ok(await links.authenticate(keep.token));
  assert.equal(await links.authenticate(gone.token), null);
  // A second unlink before the watch came back keeps the key the watch really holds.
  const third = await links.claim((await links.createCode("local-us")).code, "Third");
  await links.remove(
    "local-us",
    (await links.phones("local-us")).find((p) => p.name === "Third")?.id ?? "",
  );
  void third;
  const [twice] = await links.watches("local-us");
  assert.equal(twice?.previous?.key, held);
  // The watch gets the newest key: the old one stops working.
  await links.delivered("local-us", watches[0]?.id ?? "", twice?.key ?? "");
  const [done] = await links.watches("local-us");
  assert.equal(done?.previous, undefined);
  assert.equal(done?.key, twice?.key);
  await links.remove(
    "local-us",
    (await links.phones("local-us")).find((p) => p.name === "Kept phone")?.id ?? "",
  );

  // The phone app can unlink itself, which is the same as Unlink in the Neddy app.
  const again = await links.createCode("local-us");
  const second = await links.claim(again.code, "Pixel 9");
  assert.equal((await links.phones("local-us")).length, 1);
  assert.deepEqual(await links.removeSelf(second.token), { removed: true });
  assert.equal((await links.phones("local-us")).length, 0);
  assert.equal(await links.authenticate(second.token), null);
  assert.deepEqual(await links.removeSelf(second.token), { removed: false });

  // A link runs out after 15 minutes, and a bad one is refused.
  const late = await links.createCode("local-us");
  clock += 16 * 60_000;
  await assert.rejects(links.claim(late.code), isStatus(404));
  await assert.rejects(links.claim("not a code"), isStatus(400));
  await db.close();
});

test("links are rate limited and a sixth phone replaces the oldest", async () => {
  const db = await createStore();
  let clock = Date.parse("2026-12-08T12:00:00Z");
  const devices = new Devices(db, () => clock);
  const links = new PhoneLinks(db, devices, () => clock);
  const tokens: string[] = [];
  for (let i = 0; i < 6; i++) {
    clock += 1000;
    const { code } = await links.createCode("local-us");
    tokens.push((await links.claim(code, `Phone ${i + 1}`)).token);
  }
  const phones = await links.phones("local-us");
  assert.deepEqual(
    phones.map((p) => p.name),
    ["Phone 2", "Phone 3", "Phone 4", "Phone 5", "Phone 6"],
  );
  assert.equal(await links.authenticate(tokens[0]), null);
  assert.equal((await links.authenticate(tokens[5]))?.owner, "local-us");

  for (let i = 0; i < 4; i++) await links.createCode("local-us");
  await assert.rejects(links.createCode("local-us"), isStatus(429));
  clock += 61 * 60_000;
  await links.createCode("local-us");
  await db.close();
});

test("a watch is given its link key as soon as it connects", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const links = new PhoneLinks(db, devices);
  const server = createServer();
  const bridge = new DeviceBridge(devices, () => {
    throw new Error("no voice in this test");
  });
  bridge.onLinkKey(
    (owner, deviceId) => links.linkFor(owner, deviceId),
    (owner, deviceId, key) => links.delivered(owner, deviceId, key),
  );
  links.onChange((owner) => bridge.refreshLink(owner));
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`;
  const { token } = await pair(devices, "local-us");
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
  const got: Record<string, unknown>[] = [];
  ws.on("message", (data: Buffer, binary: boolean) => {
    if (!binary) got.push(JSON.parse(data.toString()));
  });
  await once(ws, "open");
  const end = Date.now() + 2000;
  while (!got.some((m) => m.type === "link") && Date.now() < end)
    await new Promise((r) => setTimeout(r, 5));
  const message = got.find((m) => m.type === "link");
  assert.ok(message, "no link message");
  const [watch] = await links.watches("local-us");
  assert.equal(message.key, watch?.key);
  assert.equal(message.phones, 0);
  // Linking a phone in the app tells the watch at once (it starts its Bluetooth only when a phone is there to use it).
  const { code } = await links.createCode("local-us");
  await links.claim(code, "Pixel");
  const end2 = Date.now() + 2000;
  while (!got.some((m) => m.type === "link" && m.phones === 1) && Date.now() < end2)
    await new Promise((r) => setTimeout(r, 5));
  assert.ok(got.some((m) => m.type === "link" && m.phones === 1 && m.key === watch?.key));
  // Unlinking it gives the watch a new key straight away, and says no phone is left.
  const [phone] = await links.phones("local-us");
  await links.remove("local-us", phone?.id ?? "");
  const end3 = Date.now() + 2000;
  while (
    !got.some((m) => m.type === "link" && m.phones === 0 && m.key !== watch?.key) &&
    Date.now() < end3
  )
    await new Promise((r) => setTimeout(r, 5));
  assert.ok(got.some((m) => m.type === "link" && m.phones === 0 && m.key !== watch?.key));
  // The old key stays usable for phones until the watch says it saved the new one.
  const newest = [...got].reverse().find((m) => m.type === "link")?.key as string;
  assert.ok((await links.watches("local-us"))[0]?.previous);
  ws.send(JSON.stringify({ type: "link.ok", id: linkIdOf(newest) }));
  const end4 = Date.now() + 2000;
  while ((await links.watches("local-us"))[0]?.previous && Date.now() < end4)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal((await links.watches("local-us"))[0]?.previous, undefined);
  ws.close();
  bridge.stop();
  server.close();
  await db.close();
});
