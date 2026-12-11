import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../apps/server/src/app.ts";
import type { Config } from "../apps/server/src/config.ts";
import { createStore } from "../apps/server/src/db.ts";
import { checkGadget, type PlayMetrics, playProblems } from "../apps/server/src/gadgets/checks.ts";
import {
  buildGadget,
  GADGET_BUILDS_PER_DAY,
  type Gadget,
  Gadgets,
  gadgetDocument,
  gadgetToolSpecs,
} from "../apps/server/src/gadgets/gadgets.ts";
import { accentInk, assembleGadget, KIT_CSS, KIT_JS } from "../apps/server/src/gadgets/kit.ts";
import { newGadgetPrompt, parseGadgetReply, partsText } from "../apps/server/src/gadgets/prompt.ts";
import { STARTERS, starterFor } from "../apps/server/src/gadgets/starters.ts";

const META = {
  title: "Magic 8-Ball",
  description: "Ask a yes-or-no question and shake for the answer.",
  emoji: "🎱",
  color: "#3B2BB5",
  uses: ["sound", "motion", "voice"],
};
const HTML = `<main class="g-screen"><h1 class="g-title">Magic 8-Ball</h1><div id="ball" aria-live="polite"><svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="50" cy="50" r="48"/></svg><p id="answer" class="g-say"></p></div><button id="ask" class="g-big">Shake or tap</button></main>`;
const JS = `const answers = ["Yes", "No", "Ask again later"];
const out = document.getElementById("answer");
async function reveal(){ G.animate(document.getElementById("ball"), "g-shake"); await G.play("magic"); const a = G.pick(answers); out.textContent = a; await G.say(a); }
document.getElementById("ask").addEventListener("click", reveal);
G.onShake(reveal);`;
const reply = (meta = META, html = HTML, js = JS, css = "#ball{display:grid;place-items:center}") =>
  `<<<META>>>\n${JSON.stringify(meta)}\n<<<HTML>>>\n${html}\n<<<CSS>>>\n${css}\n<<<JS>>>\n${js}`;

test("a gadget's reply is read into its parts, and anything odd in the meta is made safe", () => {
  const parsed = parseGadgetReply(reply());
  assert.ok("parts" in parsed);
  if (!("parts" in parsed)) return;
  assert.equal(parsed.parts.title, "Magic 8-Ball");
  assert.deepEqual(parsed.parts.uses, ["sound", "motion", "voice"]);
  const odd = parseGadgetReply(
    reply({ ...META, emoji: '<img src=x onerror="1">', color: "red", uses: ["sound", "camera"] }),
  );
  assert.ok("parts" in odd && odd.parts.emoji === "✨" && odd.parts.color === "#FF5A5F");
  assert.ok("parts" in odd && odd.parts.uses.join() === "sound", "only uses the kit knows");
  assert.match(
    String((parseGadgetReply("just some text") as { error: string }).error),
    /four-part/,
  );
});

test("the checks pass a good gadget and stop what would break it or let it leave the page", () => {
  const parts = (parseGadgetReply(reply()) as { parts: Parameters<typeof checkGadget>[0] }).parts;
  assert.deepEqual(
    checkGadget(parts, assembleGadget(parts)),
    [],
    "SVG's namespace address isn't a web address",
  );
  const with_ = (js: string, html = HTML) => {
    const p = { ...parts, js, html };
    return checkGadget(p, assembleGadget(p));
  };
  const safety = (problems: ReturnType<typeof checkGadget>) => problems.some((p) => p.safety);
  assert.ok(safety(with_(`${JS}\nfetch("/x")`)), "network");
  assert.ok(safety(with_(`${JS}\neval("1")`)), "eval");
  assert.ok(safety(with_(`${JS}\nwindow.location = "x"`)), "leaving the page");
  assert.ok(safety(with_(JS, `${HTML}<img src="https://example.com/a.png">`)), "outside image");
  assert.ok(safety(with_(JS, `${HTML}<input type="password">`)), "password box");
  assert.ok(safety(with_(JS, `${HTML}<script src="x.js"></script>`)), "outside script");
  const storage = with_(`${JS}\nlocalStorage.setItem("a", 1)`);
  assert.ok(storage.length && !safety(storage), "storage throws here: fixable, not unsafe");
  assert.match(with_("function (")[0]?.message ?? "", /doesn't run/);
  assert.match(with_(`${JS}\nalert("hi")`)[0]?.message ?? "", /alert/);
  // Ordinary code that only looks like the risky kind is left alone.
  assert.deepEqual(
    with_(
      `${JS}\nconst top = el => el.getBoundingClientRect().top.toFixed(0); const parentNode = 1; // see //notes.here`,
    ),
    [],
  );
});

test("what the browser saw becomes problems the model can fix", () => {
  const problems = playProblems([
    {
      width: 390,
      height: 1400,
      overflowX: 30,
      errors: ["G.plya is not a function"],
      shown: 0,
      smallTargets: ["button “x”"],
    },
  ]);
  const text = problems.map((p) => p.message).join("\n");
  assert.match(text, /G\.plya is not a function/);
  assert.match(text, /blank/);
  assert.match(text, /30 px wider/);
  assert.match(text, /one phone screen/);
  assert.match(text, /smaller than 44 px/);
  assert.deepEqual(
    playProblems([{ width: 390, height: 844, overflowX: 0, errors: [], shown: 12 }]),
    [],
  );
});

test("a gadget page runs sandboxed: our policy comes first, the kit runs before its script", () => {
  const parts = (parseGadgetReply(reply()) as { parts: Parameters<typeof checkGadget>[0] }).parts;
  const page = gadgetDocument({ title: "8 <Ball>", parts, color: parts.color });
  assert.ok(page.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.match(page, /connect-src 'none'/);
  assert.match(page, /<title>8 &lt;Ball&gt;<\/title>/);
  assert.ok(
    page.indexOf(KIT_JS.slice(0, 40)) < page.indexOf("const answers"),
    "the kit is ready before the gadget's script",
  );
  const sneaky = assembleGadget({
    ...parts,
    js: 'const s = "</script><script>alert(1)</script>";',
  });
  assert.equal(
    sneaky.match(/<\/script>/g)?.length,
    2,
    "a gadget can't close its own script tag early",
  );
});

test("a build fixes what the try-out found, and keeps the best version", async () => {
  let calls = 0;
  const built = await buildGadget("make a magic 8 ball", {
    complete: async () => (++calls === 1 ? reply(META, HTML, `${JS}\nG.plya("x")`) : reply()),
    play: async (html) => [
      {
        width: 390,
        height: 844,
        overflowX: 0,
        shown: 9,
        errors: html.includes("G.plya") ? ["G.plya is not a function"] : [],
      },
    ],
  });
  assert.equal(calls, 2);
  assert.equal(built.problems.length, 0);
  assert.equal(built.played, true);
  await assert.rejects(
    buildGadget("x", {
      complete: async () => reply(META, HTML, `${JS}\nfetch("https://x.test")`),
      rounds: 2,
    }),
    /thrown away/,
  );
});

test("the play-through fails a gadget that talks by itself or does nothing when tapped (owner, 2026-12-11)", () => {
  const page = (played: Partial<NonNullable<PlayMetrics["played"]>>) => [
    {
      width: 390,
      height: 844,
      overflowX: 0,
      errors: [],
      shown: 9,
      played: {
        idleSays: 0,
        idleSounds: 0,
        taps: 4,
        changed: 4,
        afterSays: 0,
        afterSounds: 0,
        steps: [],
        ...played,
      },
    },
  ];
  const breaking = (played: Partial<NonNullable<PlayMetrics["played"]>>) =>
    playProblems(page(played))
      .filter((p) => p.breaking)
      .map((p) => p.message)
      .join(" | ");
  assert.equal(breaking({}), "", "a gadget that answers each tap passes");
  assert.equal(breaking({ idleSays: 1 }), "", "one hello when it opens is fine");
  assert.match(breaking({ idleSays: 3 }), /Left alone for 3 seconds .* spoke 3 times by itself/);
  assert.match(breaking({ idleSounds: 6 }), /started 6 sounds by itself/);
  assert.match(
    breaking({ afterSays: 8, steps: ["8: spoke"] }),
    /spoke 8 more times by itself: something keeps triggering itself.*8: spoke/,
    "the Magic 8-Ball that kept answering, with what happened tap by tap",
  );
  assert.match(breaking({ taps: 9, changed: 0 }), /Tapping it did nothing: 9 controls were tapped/);
  assert.match(breaking({ taps: 0, changed: 0 }), /nothing on the first screen can be tapped/);
  assert.match(
    breaking({ taps: 6, changed: 2 }),
    /Most of its controls did nothing when tapped \(2 of 6/,
  );
  assert.equal(
    breaking({ taps: 16, changed: 15 }),
    "",
    "a finished game's squares stop answering: that's fine",
  );
});

test("a gadget that still doesn't work when played, or couldn't be played, is never kept", async () => {
  const looping = {
    idleSays: 0,
    idleSounds: 0,
    taps: 1,
    changed: 1,
    afterSays: 8,
    afterSounds: 0,
    steps: ["8: spoke"],
  };
  const fine = { ...looping, afterSays: 0 };
  const prompts: string[] = [];
  await assert.rejects(
    buildGadget("make a magic 8 ball", {
      complete: async (_system, prompt) => {
        prompts.push(prompt);
        return reply();
      },
      play: async () => [
        { width: 390, height: 844, overflowX: 0, errors: [], shown: 9, played: looping },
      ],
    }),
    /didn’t work when I played it, even after fixing it, so it wasn’t kept/,
  );
  assert.equal(prompts.length, 2, "one fix round");
  assert.match(
    prompts[1],
    /spoke 8 more times by itself/,
    "the fix round is told what the play-through saw",
  );

  let calls = 0;
  const fixed = await buildGadget("make a magic 8 ball", {
    complete: async () => reply(),
    play: async () => [
      {
        width: 390,
        height: 844,
        overflowX: 0,
        errors: [],
        shown: 9,
        played: ++calls === 1 ? looping : fine,
      },
    ],
  });
  assert.equal(fixed.played, true);
  assert.equal(fixed.rounds, 2, "the fixed version is the one kept");

  for (const play of [
    async () => undefined,
    async () => [],
    async () => Promise.reject(new Error("worker down")),
  ]) {
    let asked = 0;
    await assert.rejects(
      buildGadget("make a magic 8 ball", {
        complete: async () => {
          asked++;
          return reply();
        },
        play,
      }),
      /couldn’t be tried out just now, so it wasn’t kept/,
    );
    assert.equal(asked, 1, "the model isn't asked again when the player is down");
  }

  await assert.rejects(
    buildGadget("x", {
      complete: async () => reply(META, HTML, "const = ;"),
      play: async () => [
        { width: 390, height: 844, overflowX: 0, errors: [], shown: 9, played: fine },
      ],
    }),
    /came out wrong|didn’t work when I played it/,
    "a script that doesn't run is never kept",
  );
});

test("the tested starting points pass the checks, and a request gets the one that fits (owner, 2026-12-11)", () => {
  for (const starter of STARTERS) {
    const parsed = parseGadgetReply(partsText(starter.parts));
    assert.ok("parts" in parsed, `${starter.kind} reads back`);
    if (!("parts" in parsed)) continue;
    assert.deepEqual(
      checkGadget(parsed.parts, assembleGadget(parsed.parts)),
      [],
      `${starter.kind} passes the checks`,
    );
  }
  const kind = (ask: string) => starterFor(ask)?.kind ?? "none";
  assert.equal(kind("a magic 8 ball that answers out loud"), "magic 8-ball");
  assert.equal(kind("Magic Eight-Ball"), "magic 8-ball");
  assert.equal(kind("tic tac toe for me and my son"), "two-player board game");
  assert.equal(kind("a maths quiz for my 6-year-old"), "quiz");
  assert.equal(kind("a times table game"), "quiz");
  assert.equal(
    kind("a whoopee cushion that farts when I sit on it"),
    "whoopee cushion or soundboard",
  );
  assert.equal(kind("roll two dice"), "dice, coin or random picker");
  assert.equal(kind("flip a coin, heads or tails"), "dice, coin or random picker");
  assert.equal(kind("a snarky stopwatch"), "none");
  assert.equal(kind("a reaction game"), "none");
  assert.equal(kind("a fortune cookie"), "none", "a fortune cookie isn't an 8-ball");
  const prompt = newGadgetPrompt("tic tac toe");
  assert.match(prompt, /A TESTED STARTING POINT\. This two-player board game is known to work/);
  assert.ok(prompt.trimEnd().endsWith("Make the gadget now."), "the request still ends the prompt");
  assert.equal(prompt.match(/Make the gadget now/g)?.length, 1);
  assert.doesNotMatch(newGadgetPrompt("a snarky stopwatch"), /STARTING POINT/);
});

test("the kit really hides hidden screens, and button text reads on every accent colour", () => {
  // .g-screen sets display:flex, which beat the hidden attribute: every screen of a quiz stayed on, stacked, and the last one
  // caught every tap (a start screen then a game never worked).
  assert.match(KIT_CSS, /\[hidden\]\{display:none!important\}/);
  const lum = (hex: string) => {
    const lin = (c: number) =>
      c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [
      number,
      number,
      number,
    ];
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };
  for (const colour of [
    "#FF5A5F",
    "#FF5A8A",
    "#FF8A3D",
    "#E8A317",
    "#2FA866",
    "#19A39A",
    "#2F8FE0",
    "#5B4BD6",
    "#9B4BD6",
    "#4A5A75",
  ])
    assert.ok(
      contrast(colour, accentInk(colour)) >= 3,
      `${colour}: ${contrast(colour, accentInk(colour)).toFixed(1)}:1`,
    );
  assert.equal(accentInk("#FF8A3D"), "#1B1430", "dark words on orange (white was 2.3:1)");
});

async function service(
  complete: () => Promise<string>,
  now = { t: Date.parse("2026-12-09T12:00:00Z") },
) {
  const db = await createStore();
  const notices: string[] = [];
  const gadgets = new Gadgets(db, {
    plan: () => ({ model: "anthropic/strong" }),
    complete: async () => complete(),
    ready: () => true,
    isAdmin: async () => true, // (gadgets are paused for everyone else: GADGETS_PAUSED)
    publicUrl: "https://api.neddy.test/",
    appUrl: "https://neddy.test",
    notify: async (_owner, title) => {
      notices.push(title);
    },
    now: () => now.t,
  });
  return { db, gadgets, notices, now };
}

test("a gadget is made, changed while the old one still plays, shared for good and copied", async () => {
  let version = "Yes";
  const { db, gadgets, notices } = await service(async () =>
    reply(META, HTML, JS.replace('"Yes"', `"${version}"`)),
  );
  // The person's latest message, as the chat would pass it.
  let said = { id: "m1", words: "make me a magic 8 ball" };
  const [make, open, list, share, unshare, remove] = gadgetToolSpecs(gadgets, "mum", {
    latest: () => said,
  }) as unknown as {
    execute: (a: unknown) => Promise<Record<string, unknown>>;
  }[];
  assert.ok(make && open && list && share && unshare && remove);
  const started = await make.execute({
    ask: "A magic 8 ball that answers my son Sam",
    name: "Magic 8-Ball",
  });
  assert.equal(started.started, true);
  const id = (started.gadget as { id: string }).id;
  assert.equal((started.gadget as { status: string }).status, "building");
  const again = await make.execute({ ask: "A magic 8 ball that answers my son Sam" });
  assert.equal((again.gadget as { id: string }).id, id, "a doubled request is the same build");
  await gadgets.settled();
  const ready = await gadgets.get("mum", id);
  assert.equal(ready.status, "ready");
  assert.equal(ready.version, 1);
  assert.equal(ready.title, "Magic 8-Ball");
  assert.equal(ready.emoji, "🎱");
  assert.deepEqual(notices, ["🎱 Magic 8-Ball is ready"]);
  assert.match(await gadgets.document("mum", id), /"Yes"/);

  // A change: the old version plays until the new one is in.
  version = "Absolutely";
  await make.execute({ ask: "Make it say Absolutely", of: id });
  assert.equal((await gadgets.get("mum", id)).status, "building");
  assert.match(await gadgets.document("mum", id), /"Yes"/, "still the old one meanwhile");
  await gadgets.settled();
  assert.match(await gadgets.document("mum", id), /"Absolutely"/);
  assert.equal((await gadgets.get("mum", id)).version, 2);
  assert.equal(
    ((await open.execute({ name: "magic 8 ball" })).gadget as { id: string }).id,
    id,
    "found by its spoken name",
  );
  assert.equal(((await list.execute({})).gadgets as unknown[]).length, 1);

  // Shared: one link, kept, never expiring.
  const link = (await share.execute({ id })) as { url: string };
  assert.match(link.url, /^https:\/\/api\.neddy\.test\/g\/[\w-]{24}$/);
  assert.equal(
    ((await share.execute({ id })) as { url: string }).url,
    link.url,
    "the same link each time",
  );
  const token = link.url.split("/").at(-1) ?? "";
  assert.equal((await gadgets.opened(token)).id, id);
  assert.equal(gadgets.addUrl(token), `https://neddy.test/?gadget=${token}`);
  assert.equal((await gadgets.get("mum", id)).shared, true);

  // Someone else adds a copy: theirs to change, and it never carries what the maker asked for.
  const copied = await gadgets.copy("friend", token);
  assert.equal(copied.gadget.copiedFrom, "Magic 8-Ball");
  const theirs = await db.get<Gadget>("friend", "gadgets", copied.gadget.id);
  assert.doesNotMatch(JSON.stringify(theirs?.asks), /Sam/);
  assert.equal(
    (await gadgets.copy("friend", token)).already,
    true,
    "adding twice doesn't make two",
  );
  await assert.rejects(gadgets.get("friend", id), /deleted/, "the original stays the maker's");

  await unshare.execute({ id });
  await assert.rejects(gadgets.opened(token), /turned off/);
  said = { id: "m2", words: "delete my magic 8 ball" };
  const asked = await remove.execute({ id });
  assert.match(String(asked.say), /Delete Magic 8-Ball for good\?/);
  const confirmId = String(asked.confirmId);
  // The same message (the model deciding for them) never counts.
  assert.equal((await remove.execute({ id, confirmId })).deleted, false);
  // A hedge or a no in their next message keeps it.
  said = { id: "m3", words: "hmm, I'm not sure" };
  assert.equal((await remove.execute({ id, confirmId })).deleted, false);
  assert.equal((await gadgets.list("mum")).length, 1, "nothing deleted until they say yes");
  const askedAgain = await remove.execute({ id });
  said = { id: "m4", words: "yes, delete it" };
  assert.equal((await remove.execute({ id, confirmId: askedAgain.confirmId })).deleted, true);
  assert.equal((await gadgets.list("mum")).length, 0);
  assert.equal((await gadgets.list("friend")).length, 1, "a copy outlives the original");
});

test("a failed build says why, a failed change keeps the old one, and the day has a limit", async () => {
  let fail = true;
  const { gadgets } = await service(async () => {
    if (fail) throw new Error("the model is down");
    return reply();
  });
  const idOf = (r: Awaited<ReturnType<typeof gadgets.start>>) =>
    ("gadget" in r && r.gadget?.id) || assert.fail(`didn't start: ${JSON.stringify(r)}`);
  const first = idOf(await gadgets.start("mum", { ask: "a whoopee cushion" }));
  await gadgets.settled();
  const failed = await gadgets.get("mum", first);
  assert.equal(failed.status, "failed");
  assert.match(
    failed.error ?? "",
    /Something went wrong/,
    "a provider's own error text never reaches the screen",
  );
  fail = false;
  const made = idOf(await gadgets.start("mum", { ask: "a magic 8 ball" }));
  await gadgets.settled();
  fail = true;
  await gadgets.start("mum", { ask: "make it purple", of: made });
  await gadgets.settled();
  const kept = await gadgets.get("mum", made);
  assert.equal(kept.status, "ready");
  assert.equal(kept.version, 1);
  assert.match(kept.error ?? "", /Something went wrong/);
  fail = false;
  for (let i = 0; i < GADGET_BUILDS_PER_DAY; i++) {
    const r = await gadgets.start("busy", { ask: `gadget ${i}` });
    if ("reason" in r) assert.fail(`stopped early at ${i}: ${r.reason}`);
    await gadgets.settled();
  }
  assert.deepEqual(await gadgets.start("busy", { ask: "one more" }), { reason: "limit" });
});

test("a build the server forgot (a restart) is closed instead of building forever", async () => {
  const { db, gadgets, now } = await service(async () => reply());
  await db.put<Gadget>("mum", "gadgets", {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Lost",
    emoji: "✨",
    color: "#FF5A5F",
    uses: [],
    asks: ["x"],
    version: 0,
    status: "building",
    buildStartedAt: new Date(now.t - 5 * 60_000).toISOString(),
    createdAt: new Date(now.t).toISOString(),
    updatedAt: new Date(now.t).toISOString(),
  });
  const lost = await gadgets.get("mum", "11111111-1111-4111-8111-111111111111");
  assert.equal(lost.status, "failed");
  assert.match(lost.error ?? "", /interrupted/);
});

test("a share link opens a play page anyone can use, with the gadget sandboxed inside it", async () => {
  const db = await createStore();
  const directory = await mkdtemp(join(tmpdir(), "openmuse-gadget-"));
  const config: Config = {
    mode: "sample",
    port: 8787,
    host: "127.0.0.1",
    publicUrl: "http://localhost:8787",
    appUrl: "http://localhost:8081",
    dataDir: directory,
    agentBackend: "sample",
    intelligenceApiKey: "test-project-key-never-sent",
    googleRedirectUri: "http://localhost:8787/api/google/callback",
    allowedOrigins: [],
  };
  const server = await createApp(db, config);
  try {
    const parts = (parseGadgetReply(reply()) as { parts: NonNullable<Gadget["parts"]> }).parts;
    const at = new Date().toISOString();
    await db.put<Gadget>("local-user", "gadgets", {
      id: "22222222-2222-4222-8222-222222222222",
      title: "Magic <8>-Ball",
      emoji: "🎱",
      color: "#3B2BB5",
      uses: ["motion"],
      asks: ["for Sam"],
      parts,
      version: 1,
      status: "ready",
      createdAt: at,
      updatedAt: at,
    });
    const gadgets = server.agent.gadgets;
    assert.ok(gadgets);
    const { url } = await gadgets.share("local-user", "22222222-2222-4222-8222-222222222222");
    const path = new URL(url).pathname;
    const page = await server.app.request(path);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Magic &lt;8&gt;-Ball/);
    assert.match(html, /Have Neddy\? Add it/);
    assert.match(html, /Tap to play/, "one tap first, so phones allow the sound");
    assert.match(
      html,
      new RegExp(`href="http://localhost:8081/\\?gadget=${path.split("/").at(-1)}"`),
    );
    assert.match(html, /sandbox="allow-scripts allow-modals"/);
    assert.doesNotMatch(html, /for Sam/, "what the maker asked for never shows");
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-src 'self'/);
    const inner = await server.app.request(`${path}/play`);
    assert.equal(inner.status, 200);
    assert.match(inner.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts/);
    assert.doesNotMatch(inner.headers.get("content-security-policy") ?? "", /allow-same-origin/);
    assert.match(await inner.text(), /const answers/);
    assert.equal(
      (await server.app.request("/api/gadgets")).status,
      401,
      "the in-app list needs a sign-in",
    );
    const gone = await server.app.request("/g/not-a-real-token-at-all");
    assert.equal(gone.status, 404);
    assert.match(await gone.text(), /This gadget isn’t available/);
  } finally {
    await server.agent.stop();
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("deleted while being made stays deleted; Try again uses the first request; names stay unique", async () => {
  const prompts: string[] = [];
  let fail = false;
  const db = await createStore();
  const notices: string[] = [];
  let release: () => void = () => undefined;
  let hold = false;
  const gadgets = new Gadgets(db, {
    plan: () => ({ model: "anthropic/strong" }),
    complete: async ({ prompt }) => {
      prompts.push(prompt);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      if (fail) throw new Error("upstream 529 overloaded_error");
      return reply();
    },
    ready: () => true,
    isAdmin: async () => true, // (gadgets are paused for everyone else: GADGETS_PAUSED)
    publicUrl: "https://api.neddy.test",
    notify: async (_owner, title) => {
      notices.push(title);
    },
  });
  const idOf = (r: Awaited<ReturnType<typeof gadgets.start>>) =>
    ("gadget" in r && r.gadget?.id) || assert.fail(`didn't start: ${JSON.stringify(r)}`);

  hold = true;
  const doomed = idOf(await gadgets.start("mum", { ask: "a coin flipper" }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await gadgets.remove("mum", doomed);
  hold = false;
  release();
  await gadgets.settled();
  assert.equal((await gadgets.list("mum")).length, 0, "it doesn't come back");
  assert.deepEqual(notices, [], "and nobody is told it's ready");

  fail = true;
  const failed = idOf(await gadgets.start("mum", { ask: "a math quiz for my son Sam, age 7" }));
  await gadgets.settled();
  assert.deepEqual(notices, ["Your gadget didn’t get made"], "a failure is told too");
  fail = false;
  prompts.length = 0;
  await gadgets.start("mum", { ask: "try again", of: failed });
  await gadgets.settled();
  assert.match(prompts[0] ?? "", /son Sam, age 7/, "made again from what was first asked");
  assert.doesNotMatch(prompts[0] ?? "", /try again/);
  assert.equal((await gadgets.get("mum", failed)).status, "ready");

  idOf(await gadgets.start("mum", { ask: "another magic 8 ball" }));
  await gadgets.settled();
  const titles = (await gadgets.list("mum")).map((g) => g.title).sort();
  assert.deepEqual(titles, ["Magic 8-Ball", "Magic 8-Ball 2"], "a spoken name finds one gadget");
});

test("a change that didn't go in is kept, and trying again redoes exactly that change", async () => {
  const prompts: string[] = [];
  let fail = false;
  const { gadgets } = await service(async () => {
    if (fail) throw new Error("timeout");
    return reply();
  });
  const original = gadgets as unknown as {
    deps: { complete: (o: { prompt: string }) => Promise<string> };
  };
  const complete = original.deps.complete;
  original.deps.complete = async (o) => {
    prompts.push(o.prompt);
    return complete(o);
  };
  const started = await gadgets.start("mum", { ask: "a magic 8 ball" });
  const id = ("gadget" in started && started.gadget?.id) || assert.fail("didn't start");
  await gadgets.settled();
  assert.deepEqual(
    await gadgets.start("mum", { ask: "try again", of: id }),
    { reason: "what-change" },
    "nothing to redo yet",
  );
  fail = true;
  await gadgets.start("mum", { ask: "make it purple", of: id });
  await gadgets.settled();
  assert.equal((await gadgets.get("mum", id)).failedChange, "make it purple");
  fail = false;
  prompts.length = 0;
  await gadgets.start("mum", { ask: "try that again", of: id });
  await gadgets.settled();
  assert.match(prompts[0] ?? "", /make it purple/);
  const done = await gadgets.get("mum", id);
  assert.equal(done.version, 2);
  assert.equal(done.failedChange, undefined);
});

test("while gadgets are paused, only the admin can make one or see the list; the agent is told plainly", async () => {
  const { GADGETS_PAUSED } = await import("../apps/server/src/gadgets/gadgets.ts");
  if (!GADGETS_PAUSED) return;
  const db = await createStore();
  let calls = 0;
  const gadgets = new Gadgets(db, {
    plan: () => ({ model: "anthropic/strong" }),
    complete: async () => {
      calls++;
      return "";
    },
    ready: () => true,
    publicUrl: "https://api.neddy.test/",
    isAdmin: async (owner) => owner === "admin",
    hasWatch: async () => true,
  });
  assert.equal(await gadgets.open("sam"), false);
  assert.equal(await gadgets.open("admin"), true);
  const refused = await gadgets.start("sam", { ask: "a tic tac toe game" });
  assert.ok("reason" in refused && refused.reason === "paused");
  assert.deepEqual(await gadgets.watchList("sam"), [], "the watch shows none either");
  const [make] = gadgetToolSpecs(gadgets, "sam");
  const run = make?.execute as unknown as (
    input: unknown,
  ) => Promise<{ started: boolean; message: string }>;
  const said = await run({ ask: "a tic tac toe game" });
  assert.equal(said.started, false);
  assert.match(said.message, /paused/);
  gadgets.ensureWatch("sam");
  await gadgets.settled();
  assert.equal(calls, 0, "nothing was built for anyone but the admin");
});
