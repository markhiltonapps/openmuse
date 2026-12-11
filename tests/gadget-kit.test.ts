import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { KIT_JS } from "../apps/server/src/gadgets/kit.ts";

/**
 * The play kit's own script, run with a pretend page and a pretend app around it, fed motion readings shaped like an Android
 * phone's (m/s², gravity included, every 45 ms as the app sends them). The clock is the test's.
 */
function kit() {
  let clock = 1_000_000;
  const sent: Record<string, unknown>[] = [];
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const host = { postMessage: (m: Record<string, unknown>) => sent.push(m) };
  const timers: { at: number; fn: () => void }[] = [];
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      listeners[type] = [...(listeners[type] ?? []), fn];
    },
    innerWidth: 390,
    innerHeight: 844,
  };
  win.window = win;
  win.parent = host;
  const sandbox = {
    window: win,
    document: {
      body: null,
      addEventListener: () => undefined,
      createElement: () => ({ style: {} }),
    },
    navigator: {},
    setTimeout: (fn: () => void, ms: number) => timers.push({ at: clock + (ms || 0), fn }),
    Date: { now: () => clock },
    Promise,
    JSON,
    Math,
    String,
    Number,
    Array,
    Object,
  };
  vm.runInNewContext(KIT_JS, sandbox);
  const G = win.G as {
    onShake: (fn: () => void) => void;
    onBump: (fn: () => void) => void;
    onTilt: (fn: (x: number, y: number) => void) => void;
    vibrate: (p?: number) => void;
    say: (text: string) => Promise<boolean>;
  };
  const deliver = (data: Record<string, unknown>) =>
    (listeners.message ?? []).forEach((fn) => {
      fn({ data: { neddyGadget: 1, ...data }, source: host });
    });
  const run = (ms: number) => {
    const end = clock + ms;
    while (clock < end) {
      clock += 5;
      for (const t of timers.splice(0).sort((a, b) => a.at - b.at))
        if (t.at <= clock) t.fn();
        else timers.push(t);
    }
  };
  /** Readings every 45 ms for ms: gravity mostly on y and z (a phone held up), plus what f adds at time t. */
  const motion = (ms: number, f: (t: number) => [number, number, number] = () => [0, 0, 0]) => {
    for (let t = 0; t < ms; t += 45) {
      const [x, y, z] = f(t);
      deliver({ type: "motion", gx: 0.3 + x, gy: 6.9 + y, gz: 6.9 + z });
      run(45);
    }
  };
  return { G, sent, deliver, run, motion };
}
const noise = (size: number) => () =>
  [(Math.random() - 0.5) * size, (Math.random() - 0.5) * size, (Math.random() - 0.5) * size] as [
    number,
    number,
    number,
  ];

test("a phone held in a hand, moved about or tapped on is not a shake", () => {
  const k = kit();
  let shakes = 0;
  let bumps = 0;
  k.G.onShake(() => shakes++);
  k.G.onBump(() => bumps++);
  k.motion(10_000, noise(1.2)); // a hand
  k.motion(3_000, (t) => [3 * Math.sin(t / 300), 4 * Math.sin(t / 250), 2 * Math.cos(t / 400)]); // walking about with it
  for (let i = 0; i < 8; i++) k.motion(400, (t) => (t < 45 ? [0, 0, 5] : [0, 0, 0])); // taps on the screen
  assert.equal(shakes, 0);
  assert.equal(bumps, 0);
});

test("one knock is a bump, not a shake; a real shake is one shake, however long it goes on for a second", () => {
  const k = kit();
  let shakes = 0;
  let bumps = 0;
  k.G.onShake(() => shakes++);
  k.G.onBump(() => bumps++);
  k.motion(500, (t) => (t < 45 ? [0, 0, 18] : [0, 0, 0])); // sat on it
  assert.equal(bumps, 1);
  assert.equal(shakes, 0);
  k.motion(1500);
  // A shake: back and forth about 3 times a second, hard (±2 g sideways).
  k.motion(900, (t) => [20 * Math.sin((2 * Math.PI * t) / 330), 0, 0]);
  assert.equal(shakes, 1, "a shake fires once");
  k.motion(2000);
  k.motion(900, (t) => [20 * Math.sin((2 * Math.PI * t) / 330), 0, 0]);
  assert.equal(shakes, 2, "and again for the next shake");
});

test("the gadget's own buzz and voice never count as shaking it (the Magic 8-Ball that answered by itself)", async () => {
  const k = kit();
  let shakes = 0;
  k.G.onShake(() => shakes++);
  // What the 8-Ball did on each answer: buzz, then speak. The phone's motor and speaker shake it hard while they run.
  k.G.vibrate(40);
  const said = k.G.say("Signs point to yes");
  const buzz = (t: number): [number, number, number] => [
    16 * Math.sin(t),
    16 * Math.cos(t * 1.3),
    9 * Math.sin(t * 0.7),
  ];
  k.motion(1500, buzz);
  const ask = k.sent.find((m) => m.type === "say");
  k.deliver({ type: "answer", id: ask?.id, value: true }); // the app finished saying it
  k.motion(300, buzz); // the last of the speaker, inside the moment after
  await said;
  k.motion(5000, noise(1.2));
  assert.equal(shakes, 0);
  // Still works once it's quiet again.
  k.motion(900, (t) => [20 * Math.sin((2 * Math.PI * t) / 330), 0, 0]);
  assert.equal(shakes, 1);
});

test("tilt keeps working while it plays sounds", () => {
  const k = kit();
  const tilts: number[] = [];
  k.G.onTilt((x) => tilts.push(x));
  k.G.vibrate(400);
  k.motion(300, () => [-6, 0, 0]);
  assert.ok(tilts.length > 3 && tilts.every((x) => x > 0.3), "tilted right while buzzing");
});

test("the play-through's counters run first, after the doctype, and count a page's own voice and sounds", async () => {
  const { withPlayCounters } = await import("../apps/worker/src/render.ts");
  const page = withPlayCounters('<!doctype html><meta charset="utf-8"><script>go()</script>');
  assert.ok(
    page.startsWith("<!doctype html><script>"),
    "nothing before the doctype (quirks mode changes the layout)",
  );
  assert.ok(
    page.indexOf("__play") < page.indexOf("go()"),
    "they run before the gadget's own script",
  );
  assert.doesNotMatch(page, /__name|=>/, "plain page script: no build helpers in the page");
  // Run them in a pretend page: a say and a sound are counted, and the say still finishes.
  const ended: string[] = [];
  const timers: (() => void)[] = [];
  class Ctx {
    createOscillator() {
      return {};
    }
    createBufferSource() {
      return {};
    }
  }
  let t = 0;
  const win: Record<string, unknown> = {
    speechSynthesis: { speak: () => assert.fail("the real voice is never used in a try-out") },
    AudioContext: Ctx,
    performance: { now: () => (t += 500) },
    Event: class {
      constructor(readonly type: string) {}
    },
    setTimeout: (fn: () => void) => timers.push(fn),
  };
  win.window = win;
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "";
  vm.runInNewContext(script, win);
  (win.speechSynthesis as { speak: (u: unknown) => void }).speak({
    onend: () => ended.push("said"),
  });
  new Ctx().createOscillator();
  for (const fn of timers) fn();
  assert.deepEqual({ ...(win.__play as object) }, { says: 1, sounds: 1 });
  assert.deepEqual(ended, ["said"]);
});
