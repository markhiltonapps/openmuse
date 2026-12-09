import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { Alarms, alarmToolSpecs } from "../apps/server/src/alarms.ts";
import { createStore } from "../apps/server/src/db.ts";
import { DeviceBridge } from "../apps/server/src/device-socket.ts";
import { Devices, pairClaimSchema } from "../apps/server/src/devices.ts";

// 9:00 PM on Wednesday 9 December 2026 in Chicago (CST, UTC-6) = 03:00 UTC on Thursday the 10th.
const START = Date.parse("2026-12-10T03:00:00Z");

async function setup(watches = 1) {
  const db = await createStore();
  let now = START;
  const sent: { owner: string; title: string; body: string; key: string }[] = [];
  const changed: string[] = [];
  let count = watches;
  const alarms = new Alarms(
    db,
    async () => "America/Chicago",
    async () => count,
    async (owner, alarm) => {
      sent.push({ owner, ...alarm });
    },
    () => now,
  );
  alarms.onChange((owner) => changed.push(owner));
  let n = 0;
  const [tool] = alarmToolSpecs(alarms, "o", () => `k${n++}`);
  assert.ok(tool);
  return {
    db,
    alarms,
    sent,
    changed,
    run: (input: Record<string, unknown>) =>
      tool.execute(input as never) as Promise<Record<string, unknown>>,
    at: (ms: number) => {
      now = ms;
    },
    setWatches: (value: number) => {
      count = value;
    },
  };
}

test("with a watch, the first alarm asks where it rings, and the answer becomes the usual place", async () => {
  const t = await setup(1);
  const ask = await t.run({ do: "set", time: "06:30" });
  assert.equal(ask.needsChoice, true);
  assert.match(
    String(ask.message),
    /Ask them once: on the watch .* or on their phone \(only a notification/,
  );
  assert.equal((await t.alarms.list("o")).alarms.length, 0, "nothing set until they answer");
  const set = await t.run({ do: "set", time: "06:30", ring: "watch" });
  assert.match(
    String(set.message),
    /Alarm set on their watch: 6:30 AM, once, next Thu, Dec 10, 6:30 AM/,
  );
  assert.match(String(set.message), /From now on their alarms ring on the watch/);
  assert.deepEqual(t.changed, ["o"], "the watch is told");
  // The next one needs no question.
  const second = await t.run({
    do: "set",
    time: "07:00",
    days: ["mon", "tue", "wed", "thu", "fri"],
    label: "Gym",
  });
  assert.match(String(second.message), /“Gym” 7:00 AM, every weekday, next Thu, Dec 10, 7:00 AM/);
  // A phone one says plainly it's only a notification.
  const phone = await t.run({ do: "set", time: "08:00", ring: "phone" });
  assert.match(String(phone.message), /on a phone it's a notification, not a ringing alarm/);
  const listed = await t.alarms.list("o");
  assert.equal(listed.usualRing, "watch", "a one-off phone alarm doesn't change the usual place");
  assert.deepEqual(
    listed.alarms.map((a) => [a.time, a.ring, a.repeats]),
    [
      ["6:30 AM", "watch", "once"],
      ["7:00 AM", "watch", "every weekday"],
      ["8:00 AM", "phone", "once"],
    ],
  );
});

test("without a watch, alarms go to the phone and say what that means", async () => {
  const t = await setup(0);
  const set = await t.run({ do: "set", time: "06:30" });
  assert.equal(set.needsChoice, undefined);
  assert.match(String(set.message), /Alarm set on their phone/);
  const asked = await t.run({ do: "set", time: "06:45", ring: "watch" });
  assert.match(String(asked.message), /no Neddy watch paired, so it can only be on the phone/);
});

test("the watch gets its alarms in its own short form: one-offs at a moment, repeats as day bits, plain text", async () => {
  const t = await setup(1);
  await t.run({ do: "set", time: "06:30", ring: "watch", label: "Flight – café" });
  await t.run({ do: "set", time: "07:00", days: ["mon", "fri"] });
  await t.run({ do: "set", time: "09:00", ring: "phone" });
  const list = await t.alarms.forWatch("o");
  assert.equal(list.length, 2, "phone alarms stay off the watch");
  assert.equal(
    list[0]?.at,
    Date.parse("2026-12-10T12:30:00Z") / 1000,
    "6:30 AM Chicago is 12:30 UTC",
  );
  assert.equal(list[0]?.d, 0);
  assert.equal(list[0]?.l, "Flight - cafe");
  assert.equal(list[1]?.d, (1 << 1) | (1 << 5), "Monday and Friday");
  assert.equal(
    list[1]?.at,
    undefined,
    "a repeating one is worked out on the watch from its own clock",
  );
  assert.deepEqual([list[1]?.h, list[1]?.m], [7, 0]);
  assert.match(String(list[0]?.i), /^[a-zA-Z0-9]{1,12}$/);
});

test("a phone alarm sends one notification; a watch alarm only moves on; repeats come round again", async () => {
  const t = await setup(1);
  await t.alarms.setUsual("o", "phone");
  await t.run({ do: "set", time: "06:30" });
  await t.run({ do: "set", time: "07:00", days: ["thu", "fri"], ring: "watch" });
  t.at(Date.parse("2026-12-10T12:31:00Z"));
  await t.alarms.deliverDue();
  await t.alarms.deliverDue();
  assert.deepEqual(
    t.sent.map((s) => [s.title, s.body]),
    [["Alarm", "It's 6:30 AM"]],
    "once only",
  );
  t.at(Date.parse("2026-12-10T13:01:00Z"));
  t.changed.length = 0;
  await t.alarms.deliverDue();
  assert.equal(t.sent.length, 1, "the watch rings its own");
  assert.deepEqual(t.changed, ["o"], "the watch's list is refreshed");
  const listed = await t.alarms.list("o");
  const repeat = listed.alarms.find((a) => a.repeats !== "once");
  assert.equal(repeat?.next, "Fri, Dec 11, 7:00 AM");
  const once = listed.alarms.find((a) => a.repeats === "once");
  assert.equal(once?.on, false, "a one-off that rang is off");
  // Gone a day later.
  t.at(Date.parse("2026-12-11T13:00:00Z"));
  await t.alarms.deliverDue();
  assert.equal((await t.alarms.list("o")).alarms.filter((a) => a.repeats === "once").length, 0);
});

test("change, pause and cancel; a past time and a missing time are refused", async () => {
  const t = await setup(1);
  await t.alarms.setUsual("o", "watch");
  const set = await t.run({ do: "set", time: "06:30" });
  const id = (await t.alarms.list("o")).alarms[0]?.id as string;
  assert.ok(set.alarm);
  const moved = await t.run({ do: "change", id, time: "06:45", days: ["sat", "sun"] });
  assert.match(String(moved.message), /6:45 AM, every weekend, next Sat, Dec 12, 6:45 AM/);
  const paused = await t.run({ do: "change", id, on: false });
  assert.equal(paused.message, "Alarm paused.");
  assert.equal((await t.alarms.forWatch("o")).length, 0, "a paused alarm leaves the watch");
  await t.run({ do: "cancel", id });
  assert.equal((await t.alarms.list("o")).alarms.length, 0);
  await assert.rejects(t.run({ do: "set", time: "06:30", date: "2026-12-01" }), /already passed/);
  await assert.rejects(t.run({ do: "set" }), /what time/);
});

test("saying the same thing twice sets one alarm", async () => {
  const db = await createStore();
  const alarms = new Alarms(
    db,
    async () => "UTC",
    async () => 0,
    async () => undefined,
    () => START,
  );
  const [tool] = alarmToolSpecs(alarms, "o", () => "same");
  assert.ok(tool);
  await tool.execute({ do: "set", time: "06:30" } as never);
  await tool.execute({ do: "set", time: "06:30" } as never);
  assert.equal((await alarms.list("o")).alarms.length, 1);
});

test("a watch gets its alarms in flat keys when it connects, and again when they change", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const alarms = new Alarms(
    db,
    async () => "America/Chicago",
    async (owner) => (await devices.list(owner)).length,
    async () => undefined,
    () => START,
  );
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    () => undefined,
    Date.now,
    async () => ({ type: "idle", t: 1 }),
  );
  alarms.onChange((owner) => bridge.refreshAlarms(owner));
  bridge.onAlarms((owner) => alarms.forWatch(owner));
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const token = ((await devices.poll(started.pollToken)) as { token: string }).token;
  await alarms.setUsual("o", "watch");
  await alarms.set("o", { do: "set", time: "06:30", label: "Gym" });
  const port = (server.address() as { port: number }).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/device/audio`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const got: Record<string, unknown>[] = [];
  ws.on("message", (data, binary) => {
    if (!binary) got.push(JSON.parse(String(data)));
  });
  await once(ws, "open");
  const wait = async (count: number) => {
    const end = Date.now() + 2000;
    while (got.filter((m) => m.type === "alarms").length < count) {
      if (Date.now() > end) assert.fail("no alarms message");
      await new Promise((r) => setTimeout(r, 5));
    }
    return got.filter((m) => m.type === "alarms").at(-1) as Record<string, unknown>;
  };
  const first = await wait(1);
  assert.equal(first.n, 1);
  assert.equal(first.h0, 6);
  assert.equal(first.m0, 30);
  assert.equal(first.d0, 0);
  assert.equal(first.a0, Date.parse("2026-12-10T12:30:00Z") / 1000);
  assert.equal(first.l0, "Gym");
  await alarms.set("o", { do: "set", time: "07:00", days: ["sat"] }, "second");
  const second = await wait(2);
  assert.equal(second.n, 2);
  assert.equal(second.d1, 1 << 6, "Saturday");
  ws.close();
  bridge.stop();
  server.close();
});

test("cancel can be undone for a day; the usual place can change; the watch says which alarms it has", async () => {
  const t = await setup(1);
  await t.alarms.setUsual("o", "watch");
  await t.run({ do: "set", time: "06:30" });
  const id = (await t.alarms.list("o")).alarms[0]?.id as string;
  const first = (await t.alarms.list("o")).alarms[0];
  assert.equal(first?.onWatch, false, "not on the watch until it says so");
  const shortId = (await t.alarms.forWatch("o"))[0]?.i as string;
  t.alarms.watchHas("o", [shortId]);
  assert.equal((await t.alarms.list("o")).alarms[0]?.onWatch, true, "the watch said it keeps it");
  const gone = await t.run({ do: "cancel", id });
  assert.match(String(gone.message), /undo that/);
  assert.equal((await t.alarms.list("o")).alarms.length, 0);
  assert.equal((await t.alarms.forWatch("o")).length, 0, "a cancelled alarm leaves the watch");
  const back = await t.run({ do: "restore", id });
  assert.equal(back.message, "Alarm brought back.");
  assert.equal((await t.alarms.list("o")).alarms.length, 1);
  const usual = await t.run({ do: "usual", ring: "phone" });
  assert.match(String(usual.message), /new alarms ring on their phone/);
  const next = await t.run({ do: "set", time: "07:00" });
  assert.match(String(next.message), /Alarm set on their phone/);
  // Gone for good a day after cancelling.
  await t.run({ do: "cancel", id });
  t.at(START + 25 * 3_600_000);
  await t.alarms.deliverDue();
  await assert.rejects(t.run({ do: "restore", id }), /not found/);
});

test("a one-off stays on the watch's list for an hour after it comes due (a watch a little behind still rings it)", async () => {
  const t = await setup(1);
  await t.alarms.setUsual("o", "watch");
  await t.run({ do: "set", time: "06:30" });
  t.at(Date.parse("2026-12-10T12:30:30Z"));
  await t.alarms.deliverDue();
  assert.equal((await t.alarms.forWatch("o")).length, 1, "still there half a minute after");
  t.at(Date.parse("2026-12-10T13:31:00Z"));
  assert.equal((await t.alarms.forWatch("o")).length, 0, "gone after the hour");
  assert.equal(
    (await t.alarms.list("o")).alarms[0]?.rang,
    "Thu, Dec 10",
    "and listed as done that day",
  );
});

test("alarms follow a new time zone: 6:30 stays 6:30 where they are", async () => {
  const db = await createStore();
  let zone = "America/Chicago";
  let now = START;
  const alarms = new Alarms(
    db,
    async () => zone,
    async () => 1,
    async () => undefined,
    () => now,
  );
  await alarms.setUsual("o", "watch");
  await alarms.set("o", { do: "set", time: "06:30" });
  await alarms.set("o", { do: "set", time: "07:00", days: ["thu", "fri"] }, "weekly");
  zone = "America/Los_Angeles";
  now = START + 60_000;
  await alarms.deliverDue();
  const listed = await alarms.list("o");
  assert.deepEqual(
    listed.alarms.map((a) => a.next),
    ["Thu, Dec 10, 6:30 AM", "Thu, Dec 10, 7:00 AM"],
    "the same clock times, in Los Angeles now",
  );
  const watch = await alarms.forWatch("o");
  assert.equal(
    watch[0]?.at,
    Date.parse("2026-12-10T14:30:00Z") / 1000,
    "6:30 AM Pacific is 14:30 UTC",
  );
});

test("the watch holds the 10 soonest: the 11th says so instead of asking for a button press; a past one-off restored is paused", async () => {
  const t = await setup(1);
  await t.alarms.setUsual("o", "watch");
  for (let i = 0; i < 11; i++)
    await t.run({
      do: "set",
      time: `0${(i % 9) + 1}:${String(10 + i).padStart(2, "0")}`.slice(-5),
      days: ["sat"],
    });
  const listed = (await t.alarms.list("o")).alarms;
  assert.equal(listed.length, 11);
  assert.equal(
    listed.filter((a) => (a as { heldBack?: boolean }).heldBack).length,
    1,
    "one waits for the earlier ones",
  );
  await t.run({ do: "set", time: "06:30", ring: "phone" });
  const once = (await t.alarms.list("o")).alarms.find((a) => a.ring === "phone");
  await t.run({ do: "cancel", id: once?.id });
  t.at(Date.parse("2026-12-10T13:00:00Z"));
  const back = await t.run({ do: "restore", id: once?.id });
  assert.match(String(back.message), /its time has passed, so it's paused/);
});
