import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createStore } from "../apps/server/src/db.ts";
import { DeviceBridge } from "../apps/server/src/device-socket.ts";
import { Devices } from "../apps/server/src/devices.ts";
import { type Gadget, Gadgets, gadgetToolSpecs } from "../apps/server/src/gadgets/gadgets.ts";
import {
  checkWatchScript,
  isBreaking,
  parseWatchReply,
  WATCH_API,
  WATCH_PART_BYTES,
  WATCH_SOUNDS,
  watchId,
  watchParts,
  watchTitle,
} from "../apps/server/src/gadgets/watch.ts";
import { WATCH_FONTS } from "../apps/server/src/gadgets/watch-fonts.ts";

const FW = "firmware/neddy_device";
const example = (name: string) => readFileSync(`firmware/tools/gadgets/${name}.lua`, "utf8");

test("the server's watch toolkit, sounds and fonts are the watch's own", () => {
  const engine = readFileSync(`${FW}/neddy_gadget.h`, "utf8");
  const api = engine.slice(
    engine.indexOf("static const luaL_Reg G_API[]"),
    engine.indexOf("{ nullptr, nullptr }"),
  );
  const names = [...api.matchAll(/\{ "([a-z]+)", gw_/g)].map((m) => m[1]);
  assert.deepEqual(
    [...names].sort(),
    [...WATCH_API].sort(),
    "every toolkit function the guide names is on the watch, and no more",
  );
  const sounds = readFileSync(`${FW}/neddy_gsfx.h`, "utf8");
  const list = sounds.slice(
    sounds.indexOf("GS_NAMES[] = {"),
    sounds.indexOf("};", sounds.indexOf("GS_NAMES[] = {")),
  );
  assert.deepEqual(
    [...list.matchAll(/"([a-z]+)"/g)].map((m) => m[1]),
    [...WATCH_SOUNDS],
  );
  const fonts = readFileSync(`${FW}/neddy_font.h`, "utf8");
  for (const [size, file] of [
    ["small", "small"],
    ["title", "title"],
    ["huge", "temp"],
  ] as const) {
    const m = new RegExp(`FNT_${file}_adv\\[96\\][^=]*=\\s*\\{([^}]*)\\}`).exec(fonts);
    const adv = (m?.[1] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map(Number);
    assert.deepEqual(
      WATCH_FONTS[size]?.adv,
      adv,
      `${size}: regenerate watch-fonts.ts from the font file`,
    );
  }
});

test("the example gadgets pass the watch check on both screens", async () => {
  for (const name of ["whoopee", "eightball", "quiz"]) {
    const check = await checkWatchScript(example(name));
    assert.deepEqual(check.problems, [], name);
    assert.ok(check.ran, name);
  }
});

test("the watch check catches what would stop, hang or look broken on the watch", async () => {
  const problems = async (lua: string) => (await checkWatchScript(lua)).problems.join(" | ");
  assert.match(await problems("function on_start() w.clear() while true do end end"), /too long/);
  assert.match(await problems("local x = 1"), /no on_start/);
  assert.match(await problems("function on_start() end function on_tap() end"), /draws nothing/);
  assert.match(
    await problems("function on_start() w.clear() end function on_tap() w.play('trumpet') end"),
    /no sound called "trumpet"/,
  );
  assert.match(
    await problems(
      "function on_start() w.clear() w.text('Yes \u{1F389}', w.cx, w.cy) end function on_tap() end",
    ),
    /emoji/,
  );
  assert.match(
    await problems("function on_start() w.clear() w.button('a', 150, 150, 40, 40, 'A') end"),
    /at least 90 x 90/,
  );
  assert.match(
    await problems(
      "function on_start() w.clear() w.text('A very long line that cannot fit', w.cx, 200, {size='title'}) end function on_tap() end",
    ),
    /past the edge/,
  );
  assert.match(
    await problems(
      "function on_start() w.clear() end function on_tap() local t = nil; t.x = 1 end",
    ),
    /gadget:1: attempt to index a nil value/,
  );
  assert.match(await problems("function on_start() w.clear() pcall(print) end"), /pcall/);
  assert.match(
    await problems(
      "function on_start() w.clear() end function on_tick() local s = 0 for i = 1, 60000 do s = s + i end end",
    ),
    /on_tick does too much/,
  );
  assert.match(await problems("function on_start() w.clear() end"), /Nothing happens/);
  assert.match(
    await problems(
      `function on_start() w.clear() end function on_tap() end\n${"-- padding\n".repeat(3300)}`,
    ),
    /KB/,
  );
  // Only one screen: the error says which.
  assert.match(
    await problems(
      "function on_start() w.clear() end function on_tap() if w.round then local t = nil; t.x = 1 end end",
    ),
    /\(on the round watch\)/,
  );
  // A word too long for its box even at half size is caught (a shorter one just shrinks on the watch).
  assert.match(
    await problems(
      "function on_start() w.clear() w.wrap('Supercalifragilistic', w.cx - 30, w.cy, 60, {size='title'}) end function on_tap() end",
    ),
    /too long for its 60-pixel box/,
  );
  assert.deepEqual(
    (
      await checkWatchScript(
        "function on_start() w.clear() w.wrap('Definitely', w.cx - 74, w.cy, 148, {size='title'}) end function on_tap() end",
      )
    ).problems,
    [],
  );
  // valign centres words on y; a wrong value is caught.
  assert.deepEqual(
    (
      await checkWatchScript(
        "function on_start() w.clear() w.text('Yes', w.cx, w.cy, {size='title', valign='middle'}) w.wrap('Not today', w.cx - 65, w.cy, 130, {size='title', valign='middle'}) end function on_tap() end",
      )
    ).problems,
    [],
  );
  assert.match(
    await problems(
      "function on_start() w.clear() w.text('Yes', w.cx, w.cy, {valign='centre'}) end function on_tap() end",
    ),
    /valign/,
  );
  // w.keep takes minutes: a timer can stay open, a word instead of a number is caught.
  assert.deepEqual(
    (await checkWatchScript("function on_start() w.keep(10) w.clear() end function on_tap() end"))
      .problems,
    [],
  );
  assert.match(
    await problems("function on_start() w.keep('long') w.clear() end function on_tap() end"),
    /w\.keep/,
  );
  // A gadget that closes itself, and one that waits with w.after, are fine.
  assert.deepEqual(
    (await checkWatchScript("function on_start() w.clear() end function on_tap() w.exit() end"))
      .problems,
    [],
  );
  assert.deepEqual(
    (
      await checkWatchScript(
        "function on_start() w.clear() w.after(500, function() w.text('Hi', w.cx, w.cy) end) end function on_tap() end",
      )
    ).problems,
    [],
  );
  assert.ok(
    isBreaking("gadget:3: attempt to call a nil value") &&
      !isBreaking('The button "x" is 40 x 40; ...'),
  );
});

test("a watch program travels in parts the phone link can carry, byte for byte", () => {
  const lua = `${example("quiz")}-- “curly” words: é\n`.repeat(3);
  const parts = watchParts(lua);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= WATCH_PART_BYTES * 2));
  assert.equal(Buffer.from(parts.join(""), "hex").toString("utf8"), lua);
  assert.ok(
    JSON.stringify({
      type: "gadget.part",
      id: "0123456789abcdef",
      v: 3,
      part: 0,
      of: parts.length,
      hex: parts[0],
    }).length < 4096,
  );
  assert.equal(watchId("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"), "1b9d6bcdbbfd4b2d");
  assert.equal(watchTitle("Sam’s {Math} Quiz 🧮"), "Sam's  Math  Quiz");
  assert.deepEqual(parseWatchReply("Here:\n<<<LUA>>>\nw.text(“Hi”)\n<<<END>>>"), {
    lua: 'w.text(\\"Hi\\")\n',
  });
});

const PHONE = `<<<META>>>\n{"title":"Whoopee Cushion","description":"Tap for a toot.","emoji":"💨","color":"#FF5A8A","uses":["sound"]}\n<<<HTML>>>\n<main class="g-screen"><button id="c" class="g-big">Tap me</button></main>\n<<<CSS>>>\n\n<<<JS>>>\ndocument.getElementById("c").addEventListener("click", () => G.play("fart"));`;
const WATCH = `<<<LUA>>>\n${example("whoopee")}<<<END>>>`;

async function service(opts: { watch?: boolean; watchReply?: () => string } = {}) {
  const db = await createStore();
  const calls: string[] = [];
  const changed: string[] = [];
  const gadgets = new Gadgets(db, {
    plan: () => ({ model: "anthropic/strong" }),
    complete: async ({ system }) => {
      const forWatch = system.includes("WATCH version");
      calls.push(forWatch ? "watch" : "phone");
      return forWatch ? (opts.watchReply?.() ?? WATCH) : PHONE;
    },
    ready: () => true,
    isAdmin: async () => true, // (gadgets are paused for everyone else: GADGETS_PAUSED)
    publicUrl: "https://api.neddy.test",
    hasWatch: async () => opts.watch ?? true,
  });
  gadgets.onWatchChange((owner) => changed.push(owner));
  return { db, gadgets, calls, changed };
}

test("a gadget made by someone with a watch gets a watch version the watch can fetch", async () => {
  const { gadgets, calls, changed } = await service();
  const started = await gadgets.start("sam", { ask: "a whoopee cushion" });
  assert.ok("gadget" in started && started.gadget);
  const id = started.gadget.id;
  await gadgets.settled();
  assert.deepEqual(calls, ["phone", "watch"], "one more model call, for the watch");
  assert.ok(changed.length >= 2, "the watch hears about the new gadget and its watch version");
  const view = await gadgets.get("sam", id);
  assert.equal(view.watch?.state, "ready");
  assert.equal(JSON.stringify(view).includes("w.play"), false, "the app never gets the program");
  const [item] = await gadgets.watchList("sam");
  assert.deepEqual(item, { id: watchId(id), t: "Whoopee Cushion", c: "#FF5A8A", v: 100, s: "r" });
  const first = await gadgets.watchPart("sam", watchId(id), 100, 0);
  assert.ok(first && first.of >= 1);
  let lua = "";
  for (let p = 0; p < (first?.of ?? 0); p++)
    lua += Buffer.from(
      (await gadgets.watchPart("sam", watchId(id), 100, p))?.hex ?? "",
      "hex",
    ).toString("utf8");
  assert.equal(lua.trim(), example("whoopee").trim());
  assert.equal(
    await gadgets.watchPart("sam", watchId(id), 1, 0),
    undefined,
    "an old version number is gone",
  );
  // The watch says it stopped: kept, shown to the app, and given to the next watch build.
  await gadgets.watchStopped("sam", watchId(id), 100, "gadget:12: attempt to index a nil value");
  assert.match((await gadgets.get("sam", id)).watch?.stopped ?? "", /gadget:12/);
  // "Fix it" on a call from the watch means the gadget that just stopped there.
  const just = await gadgets.justStopped("sam");
  assert.equal(just?.id, id);
  assert.match(just?.what ?? "", /gadget:12/);
  // A watch-only fix: one watch model call, the phone version untouched and not counted, and a new number so the watch fetches it.
  const phoneBefore = (await gadgets.get("sam", id)).version;
  const fixed = await gadgets.fixWatch("sam", id, "it stopped on the watch: gadget:12");
  assert.ok("started" in fixed && fixed.started);
  await gadgets.settled();
  assert.deepEqual(calls, ["phone", "watch", "watch"], "only the watch version was made again");
  const after = await gadgets.get("sam", id);
  assert.equal(after.version, phoneBefore, "the phone version is the same");
  assert.equal(after.watch?.stopped, undefined, "the new watch version starts clean");
  const [again] = await gadgets.watchList("sam");
  assert.equal(again?.v, 101, "the watch sees a new number and fetches it");
  assert.ok(await gadgets.watchPart("sam", watchId(id), 101, 0));
  assert.equal(await gadgets.justStopped("sam"), undefined, "nothing has stopped since");
  // Through the tool the agent calls ("fix it" on the watch): watch_only makes only the watch version again.
  const [make] = gadgetToolSpecs(gadgets, "sam", { device: true });
  const run = make?.execute as unknown as (input: unknown) => Promise<unknown>;
  const said = (await run({ ask: "it stopped on the watch", of: id, watch_only: true })) as {
    started: boolean;
    message: string;
  };
  assert.equal(said.started, true);
  assert.match(said.message, /phone version stays as it is/);
  await gadgets.settled();
  assert.deepEqual(calls, ["phone", "watch", "watch", "watch"]);
});

test("no watch: no watch version and no extra cost; a watch version that won't run leaves it phone-only", async () => {
  const none = await service({ watch: false });
  await none.gadgets.start("sam", { ask: "a whoopee cushion" });
  await none.gadgets.settled();
  assert.deepEqual(none.calls, ["phone"]);
  const broken = await service({
    watchReply: () => "<<<LUA>>>\nfunction on_start() while true do end end\n<<<END>>>",
  });
  const started = await broken.gadgets.start("sam", { ask: "a whoopee cushion" });
  await broken.gadgets.settled();
  assert.deepEqual(broken.calls, ["phone", "watch", "watch"], "one fix round");
  const id = "gadget" in started && started.gadget ? started.gadget.id : "";
  const view = await broken.gadgets.get("sam", id);
  assert.equal(view.ready, true, "the phone version still plays");
  assert.equal(view.watch?.state, "failed");
  assert.equal((await broken.gadgets.watchList("sam"))[0]?.s, "p");
});

test("older gadgets get a watch version when a watch connects, a few a day", async () => {
  const { db, gadgets, calls } = await service();
  const at = new Date().toISOString();
  for (let i = 0; i < 12; i++)
    await db.put<Gadget>("sam", "gadgets", {
      id: `0000000${i.toString(16)}-0000-4000-8000-000000000000`,
      title: `Old ${i}`,
      emoji: "✨",
      color: "#2F8FE0",
      uses: [],
      asks: ["something"],
      parts: {
        title: `Old ${i}`,
        emoji: "✨",
        color: "#2F8FE0",
        uses: [],
        html: "<main></main>",
        js: "",
      },
      version: 1,
      status: "ready",
      createdAt: at,
      updatedAt: at,
    });
  gadgets.ensureWatch("sam");
  gadgets.ensureWatch("sam");
  await gadgets.settled();
  assert.equal(
    calls.filter((c) => c === "watch").length,
    10,
    "ten a day, and asking twice doesn't double it",
  );
  const list = await gadgets.watchList("sam");
  assert.equal(list.filter((g) => g.s === "r").length, 10);
});

test("the watch bridge sends the list on connect, parts on request, and keeps 'stopped' reports", async () => {
  const { db, gadgets } = await service();
  const started = await gadgets.start("sam", { ask: "a whoopee cushion" });
  await gadgets.settled();
  const id = "gadget" in started && started.gadget ? watchId(started.gadget.id) : "";
  const sent: unknown[] = [];
  const bridge = new DeviceBridge(
    new Devices(db),
    () => undefined,
    () => undefined,
  );
  bridge.onGadgets({
    list: (owner) => gadgets.watchList(owner),
    part: (owner, gid, v, p) => gadgets.watchPart(owner, gid, v, p),
    stopped: (owner, gid, v, what) => gadgets.watchStopped(owner, gid, v, what),
    ensure: () => undefined,
  });
  const connection = {
    owner: "sam",
    ws: { readyState: 1, send: (data: string) => sent.push(JSON.parse(data)) },
  };
  const internal = bridge as unknown as {
    pushGadgets: (c: unknown) => Promise<void>;
    fromText: (c: unknown, bytes: Uint8Array) => void;
  };
  await internal.pushGadgets(connection);
  assert.deepEqual((sent[0] as { type: string; items: unknown[] }).type, "gadgets");
  internal.fromText(
    connection,
    new TextEncoder().encode(JSON.stringify({ type: "gadget.get", id, v: 100, part: 0 })),
  );
  await new Promise((r) => setTimeout(r, 50));
  const part = sent[1] as { type: string; hex: string; of: number };
  assert.equal(part.type, "gadget.part");
  assert.ok(part.hex.length > 0 && part.of >= 1);
  internal.fromText(
    connection,
    new TextEncoder().encode(JSON.stringify({ type: "gadget.get", id, v: 9, part: 0 })),
  );
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((sent[2] as { gone?: number }).gone, 1, "a version that's gone says so");
  internal.fromText(
    connection,
    new TextEncoder().encode(
      JSON.stringify({ type: "gadget.problem", id, v: 100, what: "gadget:4: boom" }),
    ),
  );
  await new Promise((r) => setTimeout(r, 50));
  const all = await gadgets.list("sam");
  assert.equal(all[0]?.watch?.stopped, "gadget:4: boom");
  bridge.stop();
});
