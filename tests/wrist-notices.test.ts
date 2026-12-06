import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createStore } from "../apps/server/src/db.ts";
import { DeviceBridge } from "../apps/server/src/device-socket.ts";
import { Devices, deviceToolSpecs, pairClaimSchema } from "../apps/server/src/devices.ts";
import {
  LATER_MS,
  LATER_URGENT_MS,
  onScreenNote,
  WristNotices,
  wireId,
  wristId,
} from "../apps/server/src/wrist-notices.ts";
import { plainForDevice } from "../packages/domain/src/device-card.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}`);
    await wait(5);
  }
}
const HOUR = 3_600_000;

test("the queue: oldest first, one key once, Later brings it back under a new id, an old answer changes nothing", async () => {
  const db = await createStore();
  let now = Date.parse("2026-12-06T15:00:00Z");
  const muted: string[] = [];
  const cleared: string[] = [];
  const notes = new WristNotices(db, {
    now: () => now,
    notUseful: async (_owner, area) => muted.push(area ?? "?"),
  });
  notes.onCleared((_owner, wire) => cleared.push(wire));
  const heard: string[] = [];
  notes.onWaiting((owner) => heard.push(owner));
  assert.equal(await notes.add("o", { key: "a", title: "First", body: "One" }), true);
  now += 1000;
  await notes.add("o", {
    key: "b",
    title: "Second",
    body: "Two",
    area: "travel",
    expires: now + HOUR,
  });
  assert.equal(
    await notes.add("o", { key: "a", title: "First", body: "Again" }),
    false,
    "a key is kept once",
  );
  assert.deepEqual(heard, ["o", "o"]);
  const a = await notes.next("o");
  assert.equal(a?.key, "a");
  assert.equal(wireId(a ?? { id: "" }), wristId("a"), "first round: the plain id");

  // On a screen: a reconnect gets the same one back, quietly.
  assert.equal(await notes.shown("o", wristId("a")), true, "first showing chimes");
  assert.equal((await notes.next("o"))?.key, "a");
  assert.equal(await notes.shown("o", wristId("a")), false, "a resend doesn't chime");
  const note = onScreenNote(await notes.onScreen("o"));
  assert.match(note, /<<<First\. One>>>/, "the notice's own words are data");
  assert.match(note, /manage_devices/, "the call is told how to answer it by voice");

  // Later: gone for an hour, then back under a new id (so a watch that answered it once shows it again).
  const later = await notes.answer("o", wristId("a"), "later");
  assert.equal(later?.outcome, "later");
  assert.deepEqual(cleared, [wristId("a")], "every watch showing it drops it");
  assert.equal(await notes.isCurrent("o", wristId("a")), false);
  assert.equal((await notes.next("o"))?.key, "b", "the next one shows meanwhile");
  now += LATER_MS + 1000;
  const back = await notes.next("o");
  assert.equal(back?.key, "a", "b expired after its hour; a is back");
  assert.equal(wireId(back ?? { id: "" }), `${wristId("a")}.1`);
  assert.equal(await notes.isCurrent("o", `${wristId("a")}.1`), true);
  assert.equal(
    await notes.answer("o", wristId("a"), "dismiss"),
    undefined,
    "an answer to the earlier round changes nothing",
  );
  assert.equal(await notes.shown("o", wristId("a")), true, "back from Later, it chimes again");

  // Not useful: answered, and the same feedback as "that wasn't useful" for its area.
  await notes.add("o", { key: "c", title: "Third", body: "Three", area: "receipts" });
  await notes.answer("o", `${wristId("a")}.1`, "dismiss");
  assert.equal((await notes.answer("o", wristId("c"), "not_useful"))?.outcome, "less");
  assert.deepEqual(muted, ["receipts"]);
  assert.equal(await notes.next("o"), undefined);
  assert.equal(await notes.answer("o", wristId("c"), "dismiss"), undefined, "an answer is final");
  await db.close();
});

test("a heads-up's own Done / Later / Not useful follow the wrist; Later is offered only when it will come back", async () => {
  const db = await createStore();
  let now = Date.parse("2026-12-06T15:00:00Z");
  const calls: string[] = [];
  const cleared: string[] = [];
  const notes = new WristNotices(db, {
    now: () => now,
    agentName: async () => "Penny",
    headsUps: {
      done: async (_o, id) => calls.push(`done ${id}`),
      snooze: async (_o, id) => {
        calls.push(`snooze ${id}`);
        return { remindAt: "x" };
      },
      notUseful: async (_o, id) => {
        calls.push(`not useful ${id}`);
        return { muted: true };
      },
      canSnooze: async (_o, id) => id === "h1",
    },
  });
  notes.onCleared((_o, wire) => cleared.push(wire));
  await notes.add("o", {
    key: "heads-up:h1",
    title: "Leave in 10",
    body: "x",
    headsUpId: "h1",
    urgent: true,
  });
  now += 1000;
  await notes.add("o", {
    key: "heads-up:h2",
    title: "Overlap",
    body: "y",
    headsUpId: "h2",
    quiet: true,
  });
  now += 1000;
  await notes.add("o", { key: "heads-up:h3", title: "Gap", body: "z", headsUpId: "h3" });
  const h1 = await notes.next("o");
  assert.ok(h1);
  const card = await notes.card("o", h1, true);
  assert.equal(card.from, "Penny");
  assert.equal(card.later, 1, "its own Later would bring it back");
  assert.equal(card.chime, 1);
  assert.ok(card.ttl > 11 * 3600 && card.ttl <= 12 * 3600, "how long it still matters, in seconds");
  assert.equal(
    (await notes.card("o", h1, true, false)).chime,
    0,
    "the watch's chime switch is off",
  );
  const h2 = (await db.list<{ key: string }>("o", "wrist-notices")).find(
    (n) => n.key === "heads-up:h2",
  );
  assert.equal(
    (await notes.card("o", h2 as never, true)).chime,
    0,
    "not buzzing the phone: no chime either",
  );
  assert.equal(
    (await notes.card("o", h2 as never, true)).later,
    0,
    "no Later where it wouldn't come back",
  );

  assert.equal((await notes.answer("o", wristId("heads-up:h1"), "later"))?.outcome, "later");
  assert.equal((await notes.answer("o", wristId("heads-up:h2"), "dismiss"))?.outcome, "done");
  assert.equal((await notes.answer("o", wristId("heads-up:h3"), "not_useful"))?.outcome, "off");
  assert.deepEqual(calls, ["snooze h1", "done h2", "not useful h3"]);
  // Its Later is the heads-up's own (it comes back through heads-ups, under a new key), so this one is done.
  assert.equal(await notes.next("o"), undefined);

  // A heads-up answered in the app: its wrist notice goes from every watch.
  await notes.add("o", { key: "heads-up:h4", title: "Dentist", body: "w", headsUpId: "h4" });
  await notes.closeHeadsUp("o", "h4");
  assert.equal(cleared.at(-1), wristId("heads-up:h4"));
  assert.equal(await notes.next("o"), undefined);

  // Neddy's own notices: Later is an hour, or ten minutes for one that can't wait; too late = cleared.
  await notes.add("o", {
    key: "go",
    title: "Leave for SFO",
    body: "now",
    urgent: true,
    expires: now + HOUR,
  });
  assert.equal((await notes.answer("o", wristId("go"), "later"))?.back, now + LATER_URGENT_MS);
  await notes.add("o", { key: "p", title: "Soon", body: "s", expires: now + 10 * 60_000 });
  const soon = (await db.list<{ key: string }>("o", "wrist-notices")).find((n) => n.key === "p");
  assert.equal((await notes.card("o", soon as never, true)).later, 0);
  assert.equal((await notes.answer("o", wristId("p"), "later"))?.outcome, "done");
  await db.close();
});

test("the device text keeps Neddy's curly quotes and dashes readable", () => {
  assert.equal(plainForDevice("It’s “time” — leave…", 80), `It's "time" - leave...`);
  assert.equal(plainForDevice("Sun, Dec 6 · SFO", 80), "Sun, Dec 6 - SFO");
});

test("watches: sync on connecting, one at a time, an answer clears every watch, Later comes back, voice answers, switches", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  let now = Date.now();
  const notes = new WristNotices(db, { now: () => now });
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    () => undefined,
    Date.now,
    async () => ({ type: "idle", t: 1 }),
    notes,
  );
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const tokens: string[] = [];
  for (const name of ["Wrist", "Desk"]) {
    const started = await devices.start("Waveshare", "1.2.3.4");
    await devices.claim("o", pairClaimSchema.parse({ code: started.code, name }));
    tokens.push(((await devices.poll(started.pollToken)) as { token: string }).token);
  }
  const listed = await devices.list("o");
  const wristDevice = listed.find((d) => d.name === "Wrist");
  const deskDevice = listed.find((d) => d.name === "Desk");
  assert.ok(wristDevice && deskDevice);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`;
  // Said while the watches slept (not connected): kept.
  await notes.add("o", {
    key: "k1",
    title: "Time to leave for SFO",
    body: "It’s 45 min away.",
    urgent: true,
  });
  now += 1000;
  await notes.add("o", { key: "k2", title: "Receipt?", body: "Add the lunch receipt." });
  const got: Record<string, unknown>[][] = [[], []];
  const open = async (i: number) => {
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${tokens[i]}` } });
    ws.on("message", (data, binary) => {
      if (!binary) got[i]?.push(JSON.parse(data.toString()));
    });
    await once(ws, "open");
    return ws;
  };
  const notices = (i: number) => (got[i] ?? []).filter((e) => e.kind === "notice");
  const of = (i: number, type: string) => (got[i] ?? []).filter((e) => e.type === type);
  const wrist = await open(0);
  await until(() => notices(0).length === 1, "the first notice on waking");
  assert.deepEqual(
    of(0, "notice.sync")[0]?.id,
    wristId("k1"),
    "on connecting, the watch is told which notice is current",
  );
  assert.equal(notices(0)[0]?.title, "Time to leave for SFO");
  assert.equal(notices(0)[0]?.body, "It's 45 min away.", "plain text for the watch");
  assert.equal(notices(0)[0]?.chime, 1);
  assert.equal(notices(0)[0]?.urgent, 1);
  assert.equal(notices(0)[0]?.from, "Neddy");
  await wait(50);
  assert.equal(notices(0).length, 1, "one at a time");

  // The second watch connects: the same notice is on screen, quietly (it already chimed once).
  const desk = await open(1);
  await until(() => notices(1).length === 1, "the other watch shows it too");
  assert.equal(notices(1)[0]?.id, notices(0)[0]?.id);
  assert.equal(notices(1)[0]?.chime, 0);

  // Later on the wrist: both watches drop it and show the next.
  wrist.send(JSON.stringify({ type: "device.notice", id: notices(0)[0]?.id, action: "later" }));
  await until(() => notices(0).length === 2 && notices(1).length === 2, "the next notice on both");
  assert.ok(
    of(1, "notice.clear").some((e) => e.id === wristId("k1")),
    "the other watch takes it off",
  );
  assert.equal(notices(0)[1]?.title, "Receipt?");

  // By voice: "got it" answers the notice on the watch, the same as a tap.
  const [tool] = deviceToolSpecs(devices, "o", { notices: notes });
  const said = (await tool?.execute({ do: "notice", answer: "dismiss" })) as { message?: string };
  assert.match(said.message ?? "", /Receipt\?/);
  await until(
    () => of(0, "notice.clear").some((e) => e.id === wristId("k2")),
    "the voice's answer clears the wrist",
  );
  await until(() => of(1, "notice.clear").some((e) => e.id === wristId("k2")), "and the desk");

  // An hour on, something new arrives: the one put off comes back first, under its new id, with its chime.
  now += 10 * 60_000 + 1000;
  await notes.add("o", { key: "k3", title: "Overlap at 3", body: "Two meetings." });
  await until(() => notices(0).length === 3, "Later's notice is back");
  assert.equal(notices(0)[2]?.id, `${wristId("k1")}.1`);
  assert.equal(notices(0)[2]?.chime, 1);
  // A watch that answered the first round never ignores this one (a different id), and an answer to the old id changes nothing.
  wrist.send(JSON.stringify({ type: "device.notice", id: wristId("k1"), action: "dismiss" }));
  await wait(50);
  assert.equal(await notes.isCurrent("o", `${wristId("k1")}.1`), true);

  // Expired while both watches show it: each one's tidy (here a settings change starts it) clears it.
  await until(() => notices(1).length === 3, "the desk has it too");
  now += 13 * HOUR;
  await devices.setSettings("o", wristDevice.id, { volume: 50 });
  await devices.setSettings("o", deskDevice.id, { volume: 50 });
  await until(
    () =>
      of(0, "notice.clear").some((e) => e.id === `${wristId("k1")}.1`) &&
      of(1, "notice.clear").some((e) => e.id === `${wristId("k1")}.1`),
    "both watches drop the expired notice",
  );

  // Notices off for the desk: it isn't sent new ones; the wrist still is.
  await devices.setSettings("o", deskDevice.id, { notices: false });
  const deskBefore = notices(1).length;
  await notes.add("o", { key: "k4", title: "Leave by 5", body: "Traffic." });
  await until(() => notices(0).some((e) => e.title === "Leave by 5"), "the wrist gets it");
  await wait(50);
  assert.equal(notices(1).length, deskBefore, "the desk, with notices off, doesn't");
  desk.close();
  wrist.close();

  // A watch reconnecting after its notice was answered elsewhere is told none is current (it drops what it shows).
  await notes.answer("o", wristId("k4"), "dismiss");
  const again = await open(0);
  await until(() => of(0, "notice.sync").length === 2, "a second sync");
  assert.equal(of(0, "notice.sync")[1]?.id, "");
  again.close();
  bridge.stop();
  server.close();
  await db.close();
});

test("a second Not useful on the watch says on the watch what it paused; voice can see a card however long it's been up", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  let now = Date.now();
  const notes = new WristNotices(db, {
    now: () => now,
    notUseful: async (_owner, area) => ({
      muted: area === "receipts",
      label: "Receipts after eating out",
    }),
  });
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    () => undefined,
    Date.now,
    async () => ({ type: "idle", t: 1 }),
    notes,
  );
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Wrist" }));
  const token = ((await devices.poll(started.pollToken)) as { token: string }).token;
  await notes.add("o", {
    key: "r1",
    title: "Add the receipt for Blue Bottle Coffee?",
    body: "You spent a while there.",
    area: "receipts",
    expires: now + 3 * HOUR,
  });
  now += 1000;
  await notes.add("o", { key: "r2", title: "Overlap at 3", body: "Two meetings." });
  const got: Record<string, unknown>[] = [];
  const ws = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  ws.on("message", (data, binary) => {
    if (!binary) got.push(JSON.parse(data.toString()));
  });
  await once(ws, "open");
  const notices = () => got.filter((e) => e.kind === "notice");
  await until(() => notices().length === 1, "the first notice");

  // Two hours on, the card is still up: a call can still see it, and "later" by voice works on it.
  now += 2 * HOUR;
  assert.equal((await notes.onScreen("o"))?.key, "r1", "on the watch however long it has been up");
  const [tool] = deviceToolSpecs(devices, "o", { notices: notes, now: () => now });
  const later = (await tool?.execute({ do: "notice", answer: "later" })) as {
    answered?: boolean;
    message?: string;
  };
  assert.equal(later.answered, false, "an hour from now is past its time: Later would lose it");
  assert.match(later.message ?? "", /stays on the watch/);
  assert.equal((await notes.onScreen("o"))?.key, "r1", "so it stays");

  // Not useful on the watch pauses receipts: the watch says so, and the next notice waits while it's read.
  ws.send(JSON.stringify({ type: "device.notice", id: notices()[0]?.id, action: "not_useful" }));
  await until(() => got.some((e) => e.kind === "fact"), "the paused card");
  const fact = got.find((e) => e.kind === "fact");
  assert.equal(fact?.label, "Paused for now", "it can end sooner than two weeks");
  assert.equal(fact?.value, "Receipts");
  assert.equal(fact?.sub, "Say: turn receipts back on");
  await wait(200);
  assert.equal(notices().length, 1, "the next notice waits while it's read");
  // By voice the same pause is said with the area's own name (never "that kind").
  await notes.add("o", {
    key: "r3",
    title: "Add the receipt for Tartine?",
    body: "x",
    area: "receipts",
  });
  await notes.shown("o", wristId("r3"));
  const said = (await tool?.execute({ do: "notice", answer: "not_useful" })) as {
    message?: string;
  };
  assert.match(said.message ?? "", /paused “Receipts after eating out” notices/);
  ws.close();
  bridge.stop();
  server.close();
  await db.close();
});
