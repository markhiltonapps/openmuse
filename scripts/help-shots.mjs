// Takes the help guide's screenshots (packages/domain/src/help.ts) from a local build of the app
// with sample data, light and dark, with numbered marks matching each topic's steps. Run it again
// whenever a screen in the guide changes (see CLAUDE.md).
//
// Before running:
//   1. The sample API on port 8787 (no personal data):
//        WORKSPACE_MODE=sample DATA_DIR=<scratch>/data PORT=8787 \
//        ALLOWED_ORIGINS=http://127.0.0.1:8081 npx tsx apps/server/src/index.ts
//   2. A web build pointed at it, served on port 8081:
//        cd apps/mobile && EXPO_PUBLIC_API_URL=http://127.0.0.1:8787 \
//          npx expo export --platform web --clear --output-dir <scratch>/web
//        python3 -m http.server 8081 --bind 127.0.0.1 --directory <scratch>/web
//   3. node scripts/help-shots.mjs            (all shots)
//      node scripts/help-shots.mjs home chat  (just these)
// Chromium comes from Playwright; set CHROMIUM_PATH to use another one. Python 3 with Pillow
// turns the pictures into WebP.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../apps/worker/node_modules/playwright/index.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "apps/mobile/public/help/shots");
const SIZES = join(ROOT, "apps/mobile/src/help-shots.ts");
const APP = process.env.HELP_SHOTS_APP ?? "http://127.0.0.1:8081/";
const PORTHOLE = join(ROOT, "apps/mobile/public/home/neddy-wave-porthole.webp");
const GADGET_PAGE = join(ROOT, "scripts/help-gadget.html");
const gadget = (id, title, emoji, color, extra = {}) => ({
  id,
  title,
  emoji,
  color,
  uses: [],
  version: 1,
  status: "ready",
  ready: true,
  shared: false,
  updatedAt: "2026-12-09T18:00:00.000Z",
  ...extra,
});
const SAMPLE_GADGETS = [
  gadget("g-cushion", "Whoopee Cushion", "💨", "#FF4F8B", {
    description: "Tap it or sit on your phone for a really loud one.",
    uses: ["sound", "motion"],
  }),
  gadget("g-ball", "Magic 8-Ball", "🎱", "#3B2BB5"),
  gadget("g-quiz", "Sam’s Math Quiz", "➕", "#00A699"),
];
const WIDTH = 390;
const HEIGHT = 844;
/** The pictures are shown at most 360px wide: twice that for sharp phone screens. */
const PICTURE_WIDTH = 720;

// A live call without a microphone or OpenAI: a fake WebRTC whose data channel the script talks
// through (window.__channel.emit).
const fakeCall = () => {
  navigator.mediaDevices.getUserMedia = async () =>
    new AudioContext().createMediaStreamDestination().stream;
  class Channel {
    readyState = "open";
    onmessage = null;
    send() {}
    emit(event) {
      this.onmessage?.({ data: JSON.stringify(event) });
    }
  }
  window.RTCPeerConnection = class {
    connectionState = "connected";
    addTrack() {}
    createDataChannel() {
      this.channel = new Channel();
      window.__channel = this.channel;
      return this.channel;
    }
    async createOffer() {
      return { type: "offer", sdp: "v=0" };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {
      setTimeout(() => this.channel.emit({ type: "session.started" }), 200);
    }
    close() {}
  };
};

const weather = () => {
  const day = (n) => {
    const d = new Date(Date.now() + n * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  return {
    weather: {
      place: "Austin, Texas",
      timeZone: "America/Chicago",
      now: { temp: 78, feelsLike: 80, sky: "Mostly sunny", emoji: "🌤️" },
      today: { high: 84, low: 66, rain: 10 },
      hours: [],
      days: [0, 1, 2, 3, 4, 5, 6].map((n) => ({
        date: day(n),
        high: 84 - n,
        low: 66,
        sky: "Mostly sunny",
        emoji: "🌤️",
      })),
      alerts: [],
      updatedAt: new Date().toISOString(),
    },
  };
};

/** A fresh page, signed in to the sample workspace, with the network the screens need. */
async function open(context, state, height = HEIGHT, backdrop = "none", start = "chat") {
  const page = await context.newPage();
  await page.setViewportSize({ width: WIDTH, height });
  page.on("pageerror", (error) => console.warn(`  page error: ${error.message}`));
  await page.addInitScript(fakeCall);
  // The pictures show each screen on the plain page, light and dark; only the Backdrop topic's
  // shows a scene (its still frame: this Chromium can't play the clips).
  await page.addInitScript((scene) => localStorage.setItem("openmuse.backdrop", scene), backdrop);
  // The bare address shows the website to visitors (index.html); a tab that has used the app stays.
  await page.addInitScript(() => sessionStorage.setItem("neddy.app", "1"));
  await page.route(/\/api\/backdrop$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { scene: backdrop, still: false } })
      : route.fallback(),
  );
  await page.route(/\/api\/avatar-media\//, (route) =>
    /poster/.test(route.request().url())
      ? route.fulfill({ path: PORTHOLE, contentType: "image/webp" })
      : route.fulfill({ status: 404, body: "" }),
  );
  // Gadgets: the sample server runs no model, so three made ones are shown on Home in every picture;
  // the Whoopee Cushion plays a real gadget page (scripts/help-gadget.html, made with the kit).
  await page.route(/\/api\/gadgets$/, (route) =>
    route.fulfill({ json: { available: true, gadgets: SAMPLE_GADGETS } }),
  );
  await page.route(/\/api\/gadgets\/g-cushion$/, (route) =>
    route.fulfill({
      json: { ...SAMPLE_GADGETS[0], document: readFileSync(GADGET_PAGE, "utf8"), link: null },
    }),
  );
  // Everyone sees these pictures: what the agent knows about "you" uses a made-up name, whatever
  // the sample server was given while testing.
  await page.route(/\/api\/persona$/, async (route) => {
    const real = await (await route.fetch()).json();
    const named = (fact) =>
      /call you|name/i.test(`${fact.key ?? ""} ${fact.label ?? ""}`)
        ? { ...fact, value: "Sam" }
        : fact;
    await route.fulfill({ json: { ...real, facts: (real.facts ?? []).map(named) } });
  });
  // The sample server runs no model, so its Activity has no jobs of its own: two are added to its
  // answer, a finished Morning brief and one waiting on the coffee approval, for the pictures.
  await page.route(/\/api\/agent$/, async (route) => {
    const response = await route.fetch();
    if (response.status() === 304) return route.fulfill({ response });
    const real = await response.json();
    const now = Date.now();
    const at = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
    const waiting = state.actions?.find((action) => action.status === "awaiting_review");
    const base = {
      kind: "agent",
      prompt: "",
      plan: [],
      evidence: [],
      input: {},
      state: {},
      attempts: 1,
      artifactIds: [],
    };
    const tasks = [
      waiting && {
        ...base,
        id: "sample-job-coffee",
        title: "Add coffee with Jamie to the calendar",
        status: "waiting_approval",
        actionId: waiting.id,
        createdAt: at(40),
        updatedAt: at(38),
      },
      {
        ...base,
        id: "sample-job-brief",
        title: "Morning brief",
        status: "succeeded",
        createdAt: at(130),
        updatedAt: at(128),
        result:
          "## Today\n**78°, mostly sunny**, with a chance of rain after 3 PM. Take an umbrella for the 4:30 pickup.\n\n## Your calendar\n- **9:30 AM** Dentist, Dr. Patel\n- **12:00 PM** Lunch with Alex at Tiny Boxwoods\n- **4:30 PM** School pickup\n\n## Waiting on you\n- Reply to **Maria** about Saturday’s party\n- Approve the coffee with Jamie\n\n## Goals\nYou’re 3 of 4 workouts into the week. One more by Friday keeps the streak.",
      },
    ].filter(Boolean);
    state.sampleTasks = tasks;
    await route.fulfill({ json: { ...real, tasks: [...tasks, ...(real.tasks ?? [])] } });
  });
  await page.route(/\/api\/agent\/tasks\/sample-job-[a-z]+$/, async (route) => {
    const id = route.request().url().split("/").pop();
    const task = (state.sampleTasks ?? []).find((item) => item.id === id);
    if (!task) return route.fulfill({ status: 404, json: { error: "Task not found" } });
    await route.fulfill({
      json: { task, events: [], artifacts: [], files: [], browsers: [], allowedApps: [] },
    });
  });
  await page.route(/\/api\/copilotkit\/info/, async (route) => {
    const real = await (await route.fetch()).json();
    const { intelligence: _i, threadEndpoints: _t, ...rest } = real;
    await route.fulfill({ json: { ...rest, mode: "sse" } });
  });
  await page.route(/\/api\/workspace$/, async (route) => {
    const real = await (await route.fetch()).json();
    // The sample's approvals expired long ago; keep them waiting for the pictures.
    const later = new Date(Date.now() + 36e5).toISOString();
    state.actions = (real.actions ?? []).map((action) =>
      action.status === "awaiting_review" ? { ...action, expiresAt: later } : action,
    );
    await route.fulfill({
      json: {
        ...real,
        actions: state.actions,
        runtime: { ...real.runtime, richThreads: true },
      },
    });
  });
  // Chats as on the real app (CopilotKit's list): a few made-up ones, and a short made-up
  // exchange in the main chat.
  {
    const ago = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
    const chat = (id, name, hours, archived = false) => ({
      id,
      agentId: "default",
      name,
      archived,
      createdAt: ago(hours + 5),
      updatedAt: ago(hours),
      lastRunAt: ago(hours),
    });
    const threads = [
      chat("t-plumber", "Plumber for the upstairs bath", 2),
      chat("t-car", "Car insurance renewal", 30),
      chat("t-kitchen", "Kitchen remodel quotes", 100),
      chat("t-denver", "Denver trip ideas", 300, true),
    ];
    await page.route(/\/api\/copilotkit\/threads/, (route) =>
      route.request().method() === "GET" && !/subscribe/.test(route.request().url())
        ? route.fulfill({ json: { threads, nextCursor: null } })
        : route.fulfill({ status: 404, json: {} }),
    );
    const exchange = [
      { id: "help-u1", role: "user", content: "What’s on my calendar today?" },
      {
        id: "help-a1",
        role: "assistant",
        content: "You have a dentist visit at 9:30 and lunch with Alex at noon.",
      },
    ];
    await page.route(/\/api\/copilotkit\/agent\/default\/connect$/, (route) => {
      const { threadId, runId } = JSON.parse(route.request().postData() || "{}");
      const events = [
        { type: "RUN_STARTED", threadId, runId },
        {
          type: "MESSAGES_SNAPSHOT",
          messages: threadId === "t-main" ? (state.exchange ?? exchange) : [],
        },
        { type: "RUN_FINISHED", threadId, runId },
      ];
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      });
    });
    await page.route(/\/api\/main-thread$/, (route) =>
      route.fulfill({ json: { threadId: "t-main", existing: true } }),
    );
    await page.route(/\/api\/threads\/archive$/, (route) => route.fulfill({ json: [] }));
    await page.route(/\/api\/chats\/(known|name)$/, (route) =>
      route.fulfill({ json: { ok: true, named: {} } }),
    );
  }
  // Heads-ups: the one-time intro seen and nothing open, so no other picture changes; the
  // Heads-ups pictures set state.headsUps (and tell the page) in their own steps.
  await page.route(/\/api\/heads-ups$/, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({
      json: {
        ...real,
        settings: { ...real.settings, introSeen: true, ...state.headsUps?.settings },
        intro: false,
        open: state.headsUps?.open ?? [],
        more: 0,
        calendar: true,
        email: true,
        look: "ok",
      },
    });
  });
  // Meal check-ins: whatever the sample has, except in the picture of one (state.mealCheckIns).
  await page.route(/\/api\/meal-checkins$/, async (route) => {
    if (!state.mealCheckIns || route.request().method() !== "GET") return route.fallback();
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: { ...real, open: state.mealCheckIns } });
  });
  await page.route(/\/api\/weather/, (route) => route.fulfill({ json: weather() }));
  await page.route(/\/api\/voice\/live$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { available: true, minutesThisMonth: 12 } })
      : route.fulfill({ json: { sdp: "v=0", sessionId: "live_help" } }),
  );
  await page.route(/\/api\/voice\/live\/live_help\/details$/, (route) =>
    route.fulfill({ json: { details: state.details ?? [] } }),
  );
  await page.route(/\/api\/voice\/live\/live_help\/(view|end)$/, (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  await page.route(/\/api\/voice\/live\/recent$/, (route) =>
    route.fulfill({ json: { sessions: [] } }),
  );
  await page.goto(APP);
  await page.waitForTimeout(3500);
  // The app opens on Home; most pictures start from the chat.
  if (start === "chat") {
    await tab(page, "Chat").click();
    await page.waitForTimeout(1200);
  }
  return page;
}

// A tab on the bottom bar (Home, Chat, Activity, You), inside the tablist named "Sections"; its
// name can carry a count after a comma ("Activity, 2 need you"). The You screen's own tab row
// (Apps, Agent, About you, …) has no name, so it isn't matched here.
const tab = (page, name) =>
  page
    .getByRole("tablist", { name: "Sections" })
    .getByRole("tab", { name: new RegExp(`^${name}(,|$)`) })
    .first();
const button = (page, name) => page.getByRole("button", { name }).first();
/** Opens a screen from the ☰ Menu (Feed, Spaces, Ideas, Goals, Files, …) by its row's exact name. */
async function viaMenu(page, name) {
  await page.getByRole("button", { name: "Menu", exact: true }).first().click();
  await page.waitForTimeout(600);
  // A row's name is its title, a full stop, then its line: "Feed. Your day, …".
  await page
    .getByRole("button", { name: new RegExp(`^${name}[.,]`) })
    .first()
    .click();
  await page.waitForTimeout(1200);
}
const say = (page, event) => page.evaluate((e) => window.__channel?.emit(e), event);
async function startCall(page) {
  await button(page, /^Talk live with/).click();
  await page.waitForTimeout(1500);
  await say(page, {
    type: "session.output_transcript.delta",
    delta: "You have a dentist visit at 9:30 and lunch with Alex at noon.",
  });
  await page.waitForTimeout(800);
}
/** Scrolls the app's own page so `target` sits below the floating header. */
async function reveal(target, gap = 150) {
  await target.evaluate((node, gap) => {
    node.scrollIntoView({ block: "start" });
    let parent = node.parentElement;
    while (parent && parent.scrollHeight <= parent.clientHeight) parent = parent.parentElement;
    parent?.scrollBy(0, -gap);
  }, gap);
  await target.page().waitForTimeout(500);
}
/** Something saved for their OK during the call, as Neddy puts it on screen. */
async function showApproval(page, state) {
  const waiting = state.actions.find((action) => action.status === "awaiting_review");
  state.details = [
    {
      id: "help-d1",
      at: new Date().toISOString(),
      question: "Clear out the junk email from this week",
      title: "Junk email from this week",
      items: [
        {
          tool: "approval",
          result: {
            actionId: waiting?.id ?? "a1",
            title: waiting?.title ?? "Move 9 emails to the trash",
          },
        },
      ],
    },
  ];
  await say(page, { type: "session.delegation.created" });
  await say(page, { type: "session.commentary.appended" });
  await page.waitForTimeout(1800);
}
/** Opens the You screen (the bar's "You" tab) and one of its inner tabs (Apps, About you, …). */
async function appsTab(page, inner) {
  await tab(page, "You").click();
  await page.waitForTimeout(1200);
  await page.getByRole("tab", { name: inner }).first().click();
  await page.waitForTimeout(1500);
}

/**
 * The location card's server answers, as the shots need them: sharing on and a parked car saved; with
 * `driving` the phone is moving, with `mileage` the log is on with drives in it, with `waiting` a
 * reminder is waiting for a place.
 */
async function mockLocation(page, { driving = false, mileage = false, waiting = false }) {
  const day = Date.now() - 2 * 86_400_000;
  // The browser has allowed location, so the card doesn't say it is blocked.
  await page.context().grantPermissions(["geolocation"]);
  await page.route(/\/api\/location(\?.*)?$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            enabled: true,
            drivingMode: true,
            driving,
            mileage,
            trips: mileage
              ? {
                  count: 6,
                  monthMeters: 68_100,
                  recent: [
                    {
                      id: "t1",
                      startedAt: day,
                      meters: 14_500,
                      to: "Elm Street, Houston",
                      purpose: "business",
                    },
                    {
                      id: "t2",
                      startedAt: day - 86_400_000,
                      meters: 8_200,
                      to: "Main Street, Midtown, Houston",
                    },
                    {
                      id: "t3",
                      startedAt: day - 3 * 86_400_000,
                      meters: 23_900,
                      to: "Westheimer Road, Houston",
                    },
                  ],
                }
              : { count: 0, monthMeters: 0, recent: [] },
            sharedAt: new Date().toISOString(),
            parked: { at: Date.now() - 35 * 60_000, place: "Main Street, Midtown, Houston" },
          },
        })
      : route.fallback(),
  );
  // Live talk is on, so Talk is a call (the driving card is shown only then).
  if (driving)
    await page.route(/\/api\/voice\/live$/, (route) =>
      route.fulfill({ json: { available: true, provider: "openai" } }),
    );
  await page.route(/\/api\/location\/place-reminders$/, (route) =>
    route.fulfill({
      json: {
        reminders: waiting
          ? [{ id: "p1", text: "Pick up the prescription", place: "Corner Pharmacy, Houston" }]
          : [],
      },
    }),
  );
}

/**
 * Each shot: the screen to show and the marks to put on it, numbered like the topic's steps
 * (a mark for each step that's on this screen). `clip` limits the picture to one part.
 */
const SHOTS = [
  {
    id: "greet",
    start: "home",
    marks: {
      1: (p) => p.getByText("Needs you", { exact: true }).first(),
      2: (p) => button(p, /^Today:/),
      3: (p) => button(p, /^Working on|^Give .* a job/),
      4: (p) => button(p, /^Talk to /),
    },
  },
  {
    id: "gadgets",
    start: "home",
    go: async (p) => {
      await p
        .getByRole("button", { name: /^Whoopee Cushion\. Opens it/ })
        .first()
        .waitFor({ timeout: 20000 });
      // Home scrolls inside its own container: bring the Gadgets card up to the top, clear of the Talk bar.
      await p.evaluate(() => {
        const heading = [...document.querySelectorAll('[role="heading"]')].find(
          (h) => (h.textContent ?? "").trim() === "Gadgets",
        );
        if (!heading) return;
        heading.scrollIntoView({ block: "start" });
        // Leave room for the header (menu, Neddy, clipboard) above the card.
        let box = heading.parentElement;
        while (box && box.scrollHeight <= box.clientHeight + 1) box = box.parentElement;
        box?.scrollBy(0, -190);
      });
      await p.waitForTimeout(800);
    },
    marks: {
      1: { find: (p) => button(p, /^Make one\. Opens the chat/), side: "top-right" },
      2: { find: (p) => button(p, /^Whoopee Cushion\. Opens it/), side: "top-right" },
    },
  },
  {
    id: "home",
    showNewJob: true,
    marks: {
      1: (p) => p.getByRole("button", { name: "Menu", exact: true }),
      2: {
        find: (p) => p.getByRole("button", { name: /^Neddy|^Open Neddy/ }).first(),
        also: (p) => p.locator("#chat-button"),
        side: "corner",
      },
      3: (p) => button(p, /^New job for/),
      4: (p) => p.getByRole("tablist", { name: "Sections" }),
    },
  },
  {
    id: "setup",
    go: async (p) => {
      await appsTab(p, /^About you/);
      await p.getByRole("button", { name: /^Set up with Neddy again/ }).click();
      await p.waitForTimeout(1500);
    },
    marks: {
      1: (p) => p.getByRole("button", { name: "Let’s go", exact: true }),
    },
  },
  {
    id: "chats",
    go: async (p) => {
      await p.locator("#chat-button").click();
      await p.waitForTimeout(1500);
    },
    marks: {
      2: { find: (p) => button(p, "New chat"), side: "inside-right" },
      3: (p) => p.getByRole("button", { name: "Options for Car insurance renewal" }),
      4: (p) => p.getByRole("button", { name: "Hide other chats" }),
    },
  },
  {
    id: "chat",
    marks: {
      1: (p) => button(p, "Attach a document"),
      2: (p) => p.getByPlaceholder("Message…").first(),
      3: (p) => button(p, /^Talk live with/),
      4: (p) => button(p, "Send message"),
    },
  },
  {
    id: "call",
    go: startCall,
    marks: {
      3: (p) => button(p, /^Mute/),
      4: (p) => button(p, /^End/),
    },
  },
  {
    id: "callbar",
    go: async (p) => {
      await startCall(p);
      await button(p, "Shrink the call. It keeps going.").click();
      await p.waitForTimeout(700);
      await viaMenu(p, "Feed");
      await p.waitForTimeout(1500);
    },
    marks: {
      2: (p) => p.getByRole("button", { name: /Go back to the call/ }).first(),
      3: (p) => button(p, /^Mute/),
    },
  },
  {
    id: "seeit",
    go: async (p, state) => {
      await startCall(p);
      await button(p, "Shrink the call. It keeps going.").click();
      await p.waitForTimeout(700);
      await showApproval(p, state);
    },
    marks: { 1: words((p) => p.getByText("See it", { exact: true }).first()) },
  },
  {
    id: "approve",
    go: async (p, state) => {
      await startCall(p);
      await showApproval(p, state);
    },
    marks: {
      1: (p) => p.getByRole("group", { name: /Needs your OK/ }).first(),
      2: (p) => p.getByRole("button", { name: /^See details/ }).first(),
      3: (p) => p.getByRole("button", { name: /^Approve/ }).first(),
    },
  },
  {
    id: "feed",
    go: async (p) => {
      await viaMenu(p, "Feed");
      await p.waitForTimeout(2500);
    },
    marks: {
      1: (p) => p.getByPlaceholder(/Make me a feed about/).first(),
      2: (p) => p.getByRole("button", { name: /°|weather|Mostly sunny/i }).first(),
      3: words((p) => p.getByText(/A slow start|on your calendar/i).first()),
      4: { find: (p) => button(p, "Log a meal"), side: "left" },
    },
  },
  {
    id: "spaces",
    go: async (p) => {
      await viaMenu(p, "Spaces");
      await p.waitForTimeout(2000);
    },
    marks: {
      2: (p) => p.getByRole("button", { name: /^Health/ }).first(),
      3: (p) => button(p, /^Start a/),
    },
  },
  {
    id: "health",
    go: async (p) => {
      await viaMenu(p, "Spaces");
      await p.waitForTimeout(1500);
      await p.getByText("Health", { exact: true }).first().click();
      await p.waitForTimeout(2500);
    },
    marks: {
      2: (p) => p.getByRole("tab", { name: "Overview" }).first(),
      3: (p) => p.getByRole("tab", { name: "Food log" }).first(),
      4: (p) => p.getByRole("tab", { name: "Playbook" }).first(),
    },
  },
  {
    id: "weight",
    go: async (p) => {
      await viaMenu(p, "Spaces");
      await p.waitForTimeout(1500);
      await p.getByText("Health", { exact: true }).first().click();
      await p.waitForTimeout(2500);
      await reveal(p.getByRole("heading", { name: "Weight", exact: true }), 160);
    },
    clip: (p) =>
      p
        .locator("div")
        .filter({ has: p.getByRole("heading", { name: "Weight", exact: true }) })
        .last(),
    marks: {
      1: words((p) => p.getByRole("heading", { name: "Weight", exact: true })),
      2: { find: (p) => p.getByLabel("Today’s weight (lb)"), side: "inside-right" },
      3: { find: (p) => p.getByRole("img", { name: /^Weight over/ }), side: "top-right" },
      4: (p) => p.getByRole("button", { name: /^Remove the weigh-in for/ }).first(),
    },
  },
  {
    id: "family",
    go: async (p) => {
      await viaMenu(p, "Spaces");
      await p.waitForTimeout(1500);
      // A fresh sample has no Family space yet: start the planner, which opens it.
      const family = p.getByText("Family", { exact: true }).first();
      if (await family.count()) await family.click();
      else
        await p
          .getByRole("button", { name: /^Start a family planner/ })
          .first()
          .click();
      await p.waitForTimeout(3500);
    },
    marks: {
      2: (p) => p.getByRole("tab", { name: "Overview" }).first(),
      4: (p) => p.getByRole("tab", { name: "Our weeks" }).first(),
    },
  },
  {
    id: "activity",
    height: 1150,
    go: async (p) => {
      await tab(p, "Activity").click();
      await p.waitForTimeout(2000);
    },
    marks: {
      1: (p) => tab(p, "Activity"),
      2: words((p) => p.getByText(/^Waiting for your OK/).first()),
      3: words((p) => p.getByText("Done", { exact: true }).first()),
      4: words((p) => p.getByText("Reviews & receipts").first()),
      5: (p) => button(p, /^Clear finished/),
    },
  },
  {
    id: "newjob",
    showNewJob: true,
    go: async (p) => {
      await button(p, /^New job for/).click();
      await p.waitForTimeout(1500);
    },
    marks: {
      2: { find: (p) => p.getByLabel("What would you like done?").first(), side: "inside-right" },
      3: (p) => button(p, /^Start job/),
    },
  },
  {
    id: "job",
    go: async (p) => {
      await tab(p, "Activity").click();
      await p.waitForTimeout(1500);
      // The sample's job is titled "Morning brief · <date>" when a routine makes it.
      await p
        .getByText(/^Morning brief/)
        .first()
        .click();
      await p.waitForTimeout(2000);
    },
    marks: {
      3: words((p) => p.getByText(/^Done · /).first()),
    },
  },
  {
    id: "apps",
    height: 1500,
    go: async (p) => {
      // The sample server has no app catalog key; Railway does, so the picture shows its search.
      await p.route(/\/api\/apps\/directory(\?.*)?$/, (route) =>
        route.fulfill({ json: { configured: true, apps: [] } }),
      );
      await appsTab(p, /^Apps$/);
      await p.waitForTimeout(800);
    },
    marks: {
      1: (p) => tab(p, "You"),
      2: { find: (p) => p.getByLabel("Search apps"), side: "inside-right" },
      3: words((p) => p.getByText("Gmail", { exact: true }).first()),
    },
  },
  {
    id: "about",
    height: 1300,
    go: (p) => appsTab(p, /About you/),
    marks: {
      2: words((p) => p.getByText("You", { exact: true }).first()),
      3: words((p) => p.getByText("What I call you", { exact: true }).first()),
      4: (p) => button(p, "Answer a few questions"),
    },
  },
  {
    id: "money",
    go: (p) => appsTab(p, /Money/),
    marks: {
      2: (p) => button(p, "Turn on purchases"),
    },
  },
  {
    id: "urgent",
    go: async (p) => {
      await appsTab(p, /Alerts/);
      await reveal(p.getByText("Urgent alerts on calls", { exact: true }).first());
    },
    marks: {
      2: (p) => p.getByRole("checkbox", { name: /^Time to leave/ }),
      3: { find: (p) => p.getByLabel(/^Add someone/).first(), side: "inside-right" },
    },
  },
  {
    // Today's dentist (1:00-2:00 pm) and Zoom with Dana (2:30 pm): a tight gap, with a second
    // heads-up as a one-line row under it.
    id: "headsups",
    go: async (p, state) => {
      const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
      const item = (fields) => ({
        urgency: "now",
        eventIds: [],
        showAt: at(-5),
        expiresAt: at(60),
        status: "open",
        createdAt: at(-5),
        ...fields,
      });
      state.headsUps = {
        open: [
          item({
            id: "a".repeat(32),
            kind: "tight_gap",
            title: "Head back right after Dentist",
            body: "Dentist ends at 2:00 pm and Zoom with Dana starts at 2:30 pm. Head out as soon as it ends. You’ll need about 30 minutes to get back.",
            moveTitle: "Zoom with Dana",
          }),
          item({
            id: "b".repeat(32),
            kind: "starting_soon",
            title: "Zoom with Dana starts at 2:30 pm",
            body: "The meeting link is ready.",
            joinUrl: "https://example.com/join/dana",
          }),
        ],
      };
      // The chat above agrees with the card: the same afternoon.
      state.exchange = [
        { id: "help-u1", role: "user", content: "What’s on my calendar this afternoon?" },
        {
          id: "help-a1",
          role: "assistant",
          content: "The dentist from 1:00 to 2:00 pm, then Zoom with Dana at 2:30 pm.",
        },
      ];
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(1800);
    },
    marks: {
      1: {
        find: (p) => p.getByRole("heading", { name: /^Head back right after Dentist/ }),
        side: "top-right",
      },
      2: (p) => button(p, /^Done$/),
      3: { find: (p) => button(p, /^Later$/), side: "top-right" },
      4: { find: (p) => button(p, "Ask for a later start"), side: "inside-right" },
      5: { find: (p) => button(p, "Stop these heads-ups"), side: "left" },
    },
  },
  {
    // Lunch asked and not answered yet, with its quick answers open above the line.
    id: "mealcheckin",
    go: async (p, state) => {
      const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
      const day = new Date().toLocaleDateString("en-CA");
      state.mealCheckIns = [
        {
          id: `${day}:lunch`,
          day,
          meal: "lunch",
          askedAt: at(-20),
          question: "What did you have for lunch?",
          yesterday: { title: "Turkey sandwich and chips", calories: 620 },
        },
      ];
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(1800);
      await button(p, /^More choices/).click();
      await p.waitForTimeout(400);
    },
    marks: {
      1: { find: (p) => button(p, /^Answer/), side: "top-right" },
      2: { find: (p) => button(p, /^More choices/), side: "top-right" },
    },
  },
  {
    id: "headsupsettings",
    height: 1100,
    // From the tab row down to More options: the dock would cover what's under it.
    clip: (p) => p.getByRole("tab", { name: /^About you/ }).first(),
    go: async (p) => {
      await appsTab(p, /Alerts/);
    },
    marks: {
      1: { find: (p) => p.getByRole("switch", { name: /^Heads-ups\./ }), side: "inside-right" },
      2: (p) => p.getByRole("radiogroup", { name: "How much I tell you" }),
      3: (p) => button(p, "More options"),
    },
  },
  {
    // Neddy's short note after hiding something. No number of any kind is in the picture.
    id: "privacy",
    go: async (p, state) => {
      state.exchange = [
        { id: "help-u1", role: "user", content: "What’s on my billing page?" },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "I hid the card number on that page so I never see it. Your next invoice is November 1.",
        },
      ];
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(1800);
    },
    // From the chat's name down to Neddy's note.
    clip: (p) => p.getByText("Main chat", { exact: true }).first(),
    marks: {
      1: { find: (p) => p.getByText("What’s on my billing page?"), side: "top-right", tight: true },
      2: { find: (p) => p.getByText(/^I hid the card number/), side: "top-right", tight: true },
    },
  },
  {
    // "Will it rain on my walk?": the answer for where they are, sunrise and sunset included.
    id: "weather-here",
    height: 700,
    go: async (p, state) => {
      state.exchange = [
        { id: "help-u1", role: "user", content: "Will it rain on my walk in the next hour?" },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "No rain where you are, in Midtown, for the next 12 hours. It’s 72°F and mostly sunny. Sunset is at 5:31 PM, about three hours from now.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: { name: "get_weather", arguments: JSON.stringify({ here: true }) },
            },
          ],
        },
        { id: "help-r1", role: "tool", toolCallId: "help-call-1", content: "{}" },
      ];
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p.getByText(/^No rain where you are/).waitFor({ timeout: 20000 });
      await p.waitForTimeout(600);
    },
    marks: {
      2: {
        find: (p) => p.getByText("Will it rain on my walk in the next hour?"),
        side: "top-right",
        tight: true,
      },
      3: { find: (p) => p.getByText(/^No rain where you are/), side: "top-right", tight: true },
    },
  },
  {
    // "Where's the nearest pharmacy?": the places card, on a plain street-grid stand-in map (the map
    // service, CARTO, isn't reachable from the sandbox).
    id: "near-me",
    height: 1250,
    go: async (p, state) => {
      const tiles = {
        light: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAC+0lEQVR42u3dMWvCQBiA4UuJqwQUcemgU7p28P/PGbo2kw5dRCKErA7XISChQilFjKfPM5118PLB24/SQrMYY4Bn9WIECAAEAM8n39VVurdflZv+kPRTmL8NACNtgHPE546nxTy5x0jozl3bDL93Dpm/DQACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAPxRbgSpO5zasT56NuodFpPCBgABgABAACAAEAAIAAQAAgABgABAACAAEAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAHAmLIYoylgA4AA4Mnkwxe7ugohTIt5KrefLdf94bjfpnLnrm1CCKtyc/nW/+Z/OLVjPcvb63t/+Pz6uP2nLyaFDQACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAA4H7lRpC6q/ynoAe4gw0AAgABgABAACAAEAAIAAQAAgABIAAjQAAgABAACAAEAAIAAYAAQADwYPJdXf34Utc2qdx+tlwnd+fe5djN3waAW8tijKaAnwFAACAAEAAIAAQADyz/5Tcy929VbvpD0k9h/jYAjLQBzhGfO54W8+QeI6E79381MBy7+dsAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgALiJLMZoCtgAIAB4Mvnwxa6uQgjTYp7K7WfLdX847rep3LlrmxDCqtxcvmX+NgAIAAQAAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAgABgABAAAjACBAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAcAVfAMvGWmpokOgAwAAAABJRU5ErkJggg==",
          "base64",
        ),
        dark: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAADB0lEQVR42u3dvWrCUBiA4WPJEEw8dHBwkF6AF+AVeP8XURwcHEo0kkGkQyCEWkoR/455ninWoSdfef2kFjpaLFcBhurNCBAACACGJ9vvqnRPX05ie5H0XZi/DQAP2gBdxF3HTZ1Mzd3hEzpzXsT+yfvM3wYAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAD+KTOC5H+E49Mwz3A8XOHl2wbAWyAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAEAAIAAQAAgABAACAAGAAOByo8VyZQrYACAAGJis/2C/q0IITV2lcvrpbN5ebDfrVM6cFzGEUE7i+VOXzT8bnx51L+/xo734qj7v/92Phyu8fNsAeAsEAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAt5IZQequ8p+CLhSf4Aw2AAgABAACAAGAAEAAIAAQAAgABAACAAEgABAACAAEAAIAAYAAQADworL9rvrxpbyIyd1Gcmc+H7v52wBw9w1QTuIL3MZr3IX52wAgABAACAAEAAKAW8j++ETm+XW/fUv6LszfBoAHbYD+Rxhtx02dTM3d4RM6c/tXA79+cmT+NgAIAAQAAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAgABgABAAAjACBAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgALil0WK5MgVsABAADEzWf7DfVSGEpq5SOf10Nm8vtpt1KmfOixhCKCfx/CnztwFAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAgABgABAACAAEAAIAAQAAkAARoAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACAAEAAIAAYAAQAAgABAACACu4Bu3h26j+xt8/wAAAABJRU5ErkJggg==",
          "base64",
        ),
      };
      await p.route(/basemaps\.cartocdn\.com/, (route) =>
        route.fulfill({
          body: route.request().url().includes("dark_all") ? tiles.dark : tiles.light,
          contentType: "image/png",
        }),
      );
      const places = [
        {
          name: "CVS Pharmacy",
          address: "500 Main Street, Houston",
          note: "about 350 ft, a minute’s walk\nHours on the map: Every day 8 am–⁠10 pm",
          lat: 29.7557,
          lng: -95.3677,
        },
        {
          name: "Walgreens",
          address: "1210 Fannin Street, Houston",
          note: "about 0.3 mi, a 6-minute walk\nHours on the map: Mon–Fri 8 am–⁠9 pm; Sat 9 am–⁠6 pm",
          lat: 29.7512,
          lng: -95.3641,
        },
        {
          name: "Midtown Pharmacy",
          address: "3000 Travis Street, Houston",
          note: "about 0.5 mi, a 10-minute walk",
          lat: 29.7498,
          lng: -95.3731,
        },
      ];
      state.exchange = [
        { id: "help-u1", role: "user", content: "Where’s the nearest pharmacy?" },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "The closest is CVS Pharmacy on Main Street, about a minute’s walk. Two more are on the map. Hours are as they’re listed there, so call first if it matters.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: { name: "find_nearby", arguments: JSON.stringify({ what: "pharmacy" }) },
            },
          ],
        },
        {
          id: "help-r1",
          role: "tool",
          toolCallId: "help-call-1",
          content: JSON.stringify({ title: "Pharmacies near you", places }),
        },
      ];
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p
        .getByRole("link", { name: /^Directions to CVS Pharmacy/ })
        .waitFor({ timeout: 20000 });
      await p.waitForTimeout(1200);
    },
    marks: {
      2: { find: (p) => p.getByPlaceholder(/^Message/), side: "inside-right" },
      3: { find: (p) => p.getByRole("group", { name: /^Map of/ }), side: "top-right" },
      4: { find: (p) => p.getByText(/^about 350 ft/), side: "top-right", tight: true },
      5: {
        find: (p) => p.getByRole("link", { name: /^Directions to CVS Pharmacy/ }),
        side: "left",
      },
    },
  },
  {
    // "Tell Dana I'm 15 minutes away": the email it writes, waiting for the person's OK.
    id: "share-where-i-am",
    height: 800,
    go: async (p, state) => {
      const body =
        "I’m near Main Street, Midtown, Houston. I’m about 15 minutes away. Here’s where I am right now: https://www.google.com/maps/search/?api=1&query=29.7547,-95.3677";
      // The sample's own approval is replaced by the email, waiting for the OK.
      await p.route(/\/api\/workspace$/, async (route) => {
        const real = await (await route.fetch()).json();
        state.actions = [
          {
            id: "help-share-1",
            kind: "email.send",
            title: "Email Dana Ruiz",
            status: "awaiting_review",
            hash: "help-share-hash",
            account: "alex@example.com",
            connectionId: "sample-google",
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 36e5).toISOString(),
            data: {
              to: ["dana@example.com"],
              cc: [],
              bcc: [],
              subject: "Where I am",
              body,
              attachmentIds: [],
            },
          },
        ];
        await route.fulfill({
          json: {
            ...real,
            actions: state.actions,
            runtime: { ...real.runtime, richThreads: true },
          },
        });
      });
      state.exchange = [
        { id: "help-u1", role: "user", content: "Tell Dana I’m about 15 minutes away." },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "Here’s the email to Dana. It has your street and a link to where you are right now. It only goes when you approve.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: {
                name: "share_where_i_am",
                arguments: JSON.stringify({ minutesAway: 15 }),
              },
            },
            {
              id: "help-call-2",
              type: "function",
              function: { name: "use_app", arguments: "{}" },
            },
          ],
        },
        {
          id: "help-r1",
          role: "tool",
          toolCallId: "help-call-1",
          content: JSON.stringify({ text: body }),
        },
        {
          id: "help-r2",
          role: "tool",
          toolCallId: "help-call-2",
          content: JSON.stringify({ status: "awaiting_review", actionId: "help-share-1" }),
        },
      ];
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p
        .getByRole("button", { name: /^Approve/ })
        .first()
        .waitFor({ timeout: 20000 });
      await p.waitForTimeout(800);
    },
    marks: {
      2: {
        find: (p) => p.getByText("Tell Dana I’m about 15 minutes away.").first(),
        side: "top-right",
        tight: true,
      },
      3: { find: (p) => p.getByText(/^To dana@example\.com/), side: "top-right", tight: true },
      4: {
        find: (p) => p.getByRole("button", { name: /^Approve/ }).first(),
        also: (p) => p.getByRole("button", { name: /^See details/ }).first(),
        side: "top-right",
      },
    },
  },
  {
    // "Build a website for…": the finished website's card in the chat, with its Open button.
    id: "website",
    height: 1000,
    go: async (p, state) => {
      const app = {
        ready: true,
        measured: true,
        id: "11111111-2222-4333-8444-555555555555",
        title: "Maveric Construction | Roofing & Repairs in Spring, TX",
        description:
          "Roof replacement, roof inspections, storm and water-damage repair, fences and repairs in Spring, TX and nearby areas.",
        kind: "website",
        version: 1,
        updatedAt: new Date().toISOString(),
      };
      state.exchange = [
        {
          id: "help-u1",
          role: "user",
          content:
            "Build a one-page website for Maveric Construction, a roofing contractor in Spring, TX. Phone (832) 281-4674. Hours Mon–Fri 8 AM–7 PM, Sat 9 AM–6 PM.",
        },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "Your website for Maveric Construction is ready. It’s checked on a phone and a computer. Open it below, and I can share it by link if you like.",
          toolCalls: [
            {
              id: `help-call-${Date.now()}`,
              type: "function",
              function: { name: "check_website_build", arguments: "{}" },
            },
          ],
        },
      ];
      state.exchange[2] = {
        id: `help-r-${Date.now()}`,
        role: "tool",
        toolCallId: state.exchange[1].toolCalls[0].id,
        content: JSON.stringify(app),
      };
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p.getByRole("button", { name: /^Open the website/ }).waitFor({ timeout: 20000 });
      await p.waitForTimeout(600);
    },
    marks: {
      1: { find: (p) => p.getByPlaceholder(/^Message/), side: "inside-right" },
      2: {
        find: (p) => p.getByText("Website", { exact: true }).last(),
        side: "left",
        tight: true,
      },
      3: { find: (p) => button(p, /^Open the website/), side: "left" },
    },
  },
  {
    // "I parked here": the parked-car card in the chat, with Directions and Found it.
    id: "park-car",
    height: 1000,
    go: async (p, state) => {
      const parked = {
        lat: 29.7547,
        lng: -95.3677,
        place: "Main Street, Midtown, Houston",
        note: "Level 3 by the elevator",
        at: Date.now() - 35 * 60_000,
      };
      state.exchange = [
        { id: "help-u1", role: "user", content: "I parked here, level 3 by the elevator." },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "Saved: Main Street in Midtown, level 3 by the elevator. Ask me “where did I park?” any time.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: {
                name: "park_car",
                arguments: JSON.stringify({ do: "save", note: parked.note }),
              },
            },
          ],
        },
        {
          id: "help-r1",
          role: "tool",
          toolCallId: "help-call-1",
          content: JSON.stringify({ parked }),
        },
      ];
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p.getByRole("button", { name: /^Directions to your car/ }).waitFor({ timeout: 20000 });
      await p.waitForTimeout(600);
    },
    marks: {
      1: { find: (p) => p.getByPlaceholder(/^Message/), side: "inside-right" },
      2: {
        find: (p) => p.getByText("Main Street, Midtown, Houston", { exact: true }).last(),
        also: (p) => p.getByText("Parked 35 minutes ago", { exact: true }),
        side: "top-right",
      },
      3: {
        find: (p) => p.getByText("Level 3 by the elevator", { exact: true }).last(),
        side: "left",
      },
      5: {
        find: (p) => button(p, /^Directions to your car/),
        also: (p) => button(p, /^Found it/),
        side: "left",
      },
    },
  },
  {
    // "Make me a picture of…": the picture card in the chat (still here: the motion is drawn live).
    id: "pictures",
    height: 1200,
    go: async (p, state) => {
      const picture = {
        fileId: "help-picture-1",
        name: "a-poodle-astronaut-floating-above-earth.webp",
        url: `${APP}home/neddy-wave-hero.webp`,
        prompt: "A poodle astronaut floating above Earth, soft morning light",
        quality: "draft",
        aspect: "square",
        moving: false,
      };
      state.exchange = [
        { id: "help-u1", role: "user", content: "Make me a picture of a poodle astronaut." },
        {
          id: "help-a1",
          role: "assistant",
          content: "Here’s a first draft. Want it sharper? Tap Make it better.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: {
                name: "make_picture",
                arguments: JSON.stringify({ prompt: picture.prompt }),
              },
            },
          ],
        },
        {
          id: "help-r1",
          role: "tool",
          toolCallId: "help-call-1",
          content: JSON.stringify({ picture }),
        },
      ];
      await p.route(/\/api\/files\/help-picture-1$/, (route) =>
        route.fulfill({
          json: {
            id: picture.fileId,
            name: picture.name,
            mimeType: "image/webp",
            size: 36670,
            pageCount: 1,
            url: picture.url,
            createdAt: new Date().toISOString(),
            source: "Made by Neddy",
          },
        }),
      );
      // The chat connected before this exchange was set: open it again.
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await p
        .getByRole("button", { name: "Make it better", exact: true })
        .waitFor({ timeout: 20000 });
      await p.waitForTimeout(600);
    },
    marks: {
      1: { find: (p) => p.getByPlaceholder(/^Message/), side: "inside-right" },
      2: { find: (p) => p.getByRole("img", { name: "Picture, made with AI" }), side: "top-right" },
      3: { find: (p) => button(p, "Share"), side: "top-right" },
      // Step 4 names both buttons; the mark goes on the one with clear room above it.
      4: { find: (p) => button(p, "Try another"), side: "top-right" },
    },
  },
  {
    // "What I used" under an answer, and its sheet: where it looked, what was kept out of view, and
    // what Neddy knows, with Forget. No number of any kind is in the picture.
    id: "receipt",
    go: async (p, state) => {
      state.exchange = [
        { id: "help-u1", role: "user", content: "What’s on my billing page?" },
        {
          id: "help-a1",
          role: "assistant",
          content:
            "I hid the card number on that page so I never see it. Your next invoice is November 1.",
          toolCalls: [
            {
              id: "help-call-1",
              type: "function",
              function: { name: "look_at_page", arguments: "{}" },
            },
            {
              id: "help-call-2",
              type: "function",
              function: { name: "search_web", arguments: '{"query":"billing"}' },
            },
          ],
        },
        { id: "help-r1", role: "tool", toolCallId: "help-call-1", content: "{}" },
        { id: "help-r2", role: "tool", toolCallId: "help-call-2", content: "{}" },
      ];
      await p.route(/\/api\/receipts\//, (route) =>
        route.fulfill({
          json: {
            turns: {
              "help-u1": { at: new Date().toISOString(), hidden: "a card number", hiddenCount: 1 },
            },
          },
        }),
      );
      const fact = (key, value) => ({
        id: key,
        key,
        value,
        source: "you",
        confidence: "told",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await p.route(/\/api\/persona$/, (route) =>
        route.fulfill({
          json: {
            facts: [
              fact("you.name", "Sam"),
              fact("work.occupation", "Landscaper"),
              fact("work.hours", "Weekdays 7 to 3"),
            ],
          },
        }),
      );
      await p.reload();
      await p.waitForTimeout(3500);
      await tab(p, "Chat").click();
      await p.waitForTimeout(2200);
      await button(p, "What I used for this answer").click();
      await p.waitForTimeout(1500);
    },
    marks: {
      1: words((p) => p.getByText("Where I looked", { exact: true })),
      2: words((p) => p.getByText("Kept out of view", { exact: true })),
      3: words((p) => p.getByText("On your About you page", { exact: true })),
    },
  },
  {
    id: "location",
    height: 1500,
    go: async (p) => {
      // A parked car is saved, as it shows on this screen.
      await mockLocation(p, {});
      await appsTab(p, /Account/);
      await reveal(p.getByText("Your location", { exact: true }).first());
    },
    marks: {
      1: (p) => p.getByRole("checkbox", { name: /^Share where I am/ }),
      4: {
        find: (p) => p.getByText("Parked car saved", { exact: true }),
        side: "top-right",
        tight: true,
      },
    },
  },
  {
    // Forget something: the privacy card's promises, a name found everywhere, and the first step.
    id: "forget",
    height: 1500,
    go: async (p) => {
      await p.route(/\/api\/privacy\/forget\/find$/, (route) =>
        route.fulfill({
          json: {
            topic: "Jordan",
            items: [
              {
                key: "memories:m1",
                kind: "memories",
                label: "Memory",
                name: "Broke up with Jordan in October",
              },
              { key: "people:p1", kind: "people", label: "Person", name: "Jordan Lee (ex)" },
              {
                key: "commitments:c1",
                kind: "commitments",
                label: "Plan",
                name: "Return Jordan’s guitar",
              },
            ],
            messages: 7,
          },
        }),
      );
      await appsTab(p, /Account/);
      await reveal(p.getByText("Privacy and your data", { exact: true }).first(), 200);
      const box = p.getByRole("textbox", { name: /Who or what should/ }).first();
      await box.click();
      await box.pressSequentially("Jordan");
      await button(p, /^Find$/).click();
      await p.waitForTimeout(900);
    },
    marks: {
      1: {
        find: (p) => p.getByText(/^Card numbers, passwords and ID numbers/).first(),
        side: "top-right",
        tight: true,
      },
      2: (p) => button(p, /^Find$/),
      3: (p) => button(p, /^Forget these/),
    },
  },
  {
    // Travel mode: Home while the phone is in another country than home.
    id: "travel",
    start: "home",
    height: 1500,
    go: async (p) => {
      await p.route(/\/api\/travel$/, (route) =>
        route.fulfill({
          json: {
            travelling: true,
            here: "Singapore",
            country: "SG",
            countryName: "Singapore",
            home: { label: "Houston, TX", country: "US" },
            localTime: "Wed 9:00 PM",
            homeTime: "Wed 7:00 AM",
            currency: { code: "SGD", name: "Singapore dollar", homeCode: "USD", rate: 1.2934 },
            emergency: [
              { for: "Police", number: "999" },
              { for: "Ambulance and fire", number: "995" },
            ],
            language: "English",
            embassy: {
              finder: "https://www.usembassy.gov/",
              label: "US embassies and consulates",
              line: "+1 202-501-4444 (US citizens’ emergency line, from abroad)",
              lineName: "US citizens’ line",
            },
          },
        }),
      );
      await p.reload();
      await p.waitForTimeout(3500);
      await reveal(p.getByText("Travelling in Singapore", { exact: true }).first(), 200);
    },
    marks: {
      1: {
        find: (p) => p.getByText("Travelling in Singapore", { exact: true }).first(),
        side: "top-right",
        tight: true,
      },
      2: { find: (p) => p.getByRole("link", { name: /^Call Police/ }).first(), tight: true },
      3: { find: (p) => p.getByRole("link", { name: /^Call US citizens/ }).first(), tight: true },
    },
  },
  {
    // Driving mode: Home while the phone is moving at car speed.
    id: "driving-mode",
    start: "home",
    go: async (p) => {
      await mockLocation(p, { driving: true });
      await p.reload();
      await p.waitForTimeout(3500);
      await p
        .getByRole("button", { name: "I’m not driving", exact: true })
        .waitFor({ timeout: 20000 });
      await p.waitForTimeout(600);
    },
    marks: {
      1: {
        find: (p) => p.getByText("Looks like you’re on the move", { exact: true }),
        side: "top-right",
        tight: true,
      },
      2: (p) => button(p, /^Talk to /),
      3: { find: (p) => button(p, "I’m not driving"), side: "left" },
    },
  },
  {
    // Plans & bookings with the "When Neddy speaks first" card: a flight, a promise and a wait being
    // tracked, Deliveries paused because two weren't useful.
    id: "speaks-first",
    height: 1700,
    go: async (p) => {
      const at = (days, hour) => {
        const d = new Date();
        d.setDate(d.getDate() + days);
        // The sample person is in Chicago (UTC-6 in winter): 9 am there.
        d.setUTCHours(hour + 6, 0, 0, 0);
        return d.toISOString();
      };
      const plan = (id, kind, title, when, where) => ({
        id,
        kind,
        title,
        at: when,
        // A to-do and a wait are usually given a day, not a time.
        ...(kind === "promise" || kind === "waiting" ? { dateOnly: true } : {}),
        timeZone: "America/Chicago",
        ...(where ? { where } : {}),
        status: "upcoming",
        when: "",
      });
      const plans = [
        plan("p1", "promise", "Send Dana the budget", at(1, 9)),
        plan("p2", "waiting", "The part from Bosch", at(2, 9)),
        plan("p3", "trip", "Flight to Phnom Penh (UA 837)", at(8, 9), "IAH, Houston"),
      ];
      await p.route(/\/api\/commitments(\?.*)?$/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({ json: { commitments: plans } })
          : route.fallback(),
      );
      await p.route(/\/api\/proactive$/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              json: {
                on: true,
                dailyLimit: 8,
                dailyCheck: true,
                areas: [
                  ["weekly", "Your weekly recap"],
                  ["travel", "Travel"],
                  ["deliveries", "Deliveries"],
                  ["bills", "Bills"],
                  ["plans", "Plans and appointments"],
                  ["promises", "Things you said you’d do"],
                  ["waiting", "Things you’re waiting on"],
                ].map(([id, name]) => ({
                  id,
                  name,
                  paused: id === "deliveries",
                  ...(id === "deliveries" ? { because: "feedback" } : {}),
                })),
              },
            })
          : route.fallback(),
      );
      await viaMenu(p, "Feed");
      await p.waitForTimeout(2500);
      await p
        .getByText(/See all plans/)
        .first()
        .click();
      await p.waitForTimeout(2000);
      await reveal(p.getByRole("heading", { name: /speaks first/ }), 40);
    },
    marks: {
      1: {
        find: (p) => p.getByText(/^Let .* speak first$/).first(),
        side: "left",
        tight: true,
      },
      2: {
        find: (p) => p.getByText("Daily check", { exact: true }),
        side: "left",
        tight: true,
      },
      3: {
        find: (p) => p.getByText("Most notices a day", { exact: true }),
        side: "left",
        tight: true,
      },
      4: {
        find: (p) => p.getByText("Deliveries", { exact: true }),
        side: "left",
        tight: true,
      },
    },
  },
  {
    // A reminder that waits for a place, on the location card with its Remove button.
    id: "place-reminders",
    height: 1500,
    go: async (p) => {
      await mockLocation(p, { waiting: true });
      await appsTab(p, /Account/);
      await reveal(p.getByText("Waiting for a place", { exact: true }), 560);
    },
    marks: {
      1: (p) => p.getByRole("checkbox", { name: /^Share where I am/ }),
      2: {
        find: (p) => p.getByText("Waiting for a place", { exact: true }),
        side: "top-right",
        tight: true,
      },
      3: { find: (p) => button(p, /^Remove reminder/), side: "left" },
    },
  },
  {
    // The mileage log: its switch, this month's miles and the Clear button.
    id: "mileage",
    height: 1500,
    go: async (p) => {
      await mockLocation(p, { mileage: true });
      await appsTab(p, /Account/);
      await reveal(p.getByText(/^This month:/), 400);
    },
    marks: {
      1: (p) => p.getByRole("checkbox", { name: /^Keep a mileage log/ }),
      2: { find: (p) => p.getByText(/^This month:/), side: "top-right", tight: true },
      3: { find: (p) => button(p, "Clear the log"), side: "left" },
    },
  },
  {
    // Pairing a device: the code field, Pair device, and the paired device with Rename and Remove.
    id: "devices",
    height: 1500,
    go: async (p) => {
      await p.route(/\/api\/devices$/, (route) =>
        route.fulfill({
          json: {
            talkReady: true,
            visible: true,
            devices: [
              {
                id: "d1",
                name: "Desk",
                model: "Waveshare watch board",
                createdAt: new Date(Date.now() - 86_400_000).toISOString(),
                lastSeenAt: new Date().toISOString(),
                connected: true,
                wifi: { networks: ["Home"], inUse: "Home" },
              },
            ],
          },
        }),
      );
      await appsTab(p, /Account/);
      await reveal(p.getByText("Pair a device", { exact: true }), 400);
      // The code the person has typed, so Pair device is live (not greyed out).
      await p.getByLabel("Code on the device").pressSequentially("482913");
      await p.waitForTimeout(300);
    },
    marks: {
      1: { find: (p) => p.getByLabel("Code on the device"), side: "inside-right" },
      2: { find: (p) => button(p, "Pair device"), side: "left" },
      3: { find: (p) => button(p, "Remove Desk"), side: "top-right" },
    },
  },
  {
    // Talk through your phone (watch-phone): on an Android phone, Link this phone turned into Open the watch link app,
    // with a phone already linked (Unlink). The browser says it's Android, as the person's phone would.
    id: "watch-phone",
    height: 1000,
    go: async (p) => {
      await p.addInitScript(() =>
        Object.defineProperty(navigator, "userAgent", {
          get: () =>
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
        }),
      );
      await p.route(/\/api\/devices$/, (route) =>
        route.fulfill({
          json: {
            talkReady: true,
            visible: true,
            devices: [
              {
                id: "d1",
                name: "Watch",
                model: "Waveshare watch board",
                createdAt: new Date(Date.now() - 86_400_000).toISOString(),
                lastSeenAt: new Date().toISOString(),
                connected: true,
                wifi: { networks: ["Home"], inUse: "Home" },
              },
            ],
          },
        }),
      );
      await p.route(/\/api\/phone-links$/, (route) =>
        route.request().method() === "POST"
          ? route.fulfill({
              status: 201,
              json: {
                code: "sample-code-for-the-help-picture",
                expiresAt: new Date(Date.now() + 900_000).toISOString(),
              },
            })
          : route.fulfill({
              json: {
                phones: [
                  {
                    id: "p1",
                    name: "Pixel 8",
                    createdAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
                    lastUsedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
                  },
                ],
              },
            }),
      );
      await p.reload();
      await appsTab(p, /Account/);
      await button(p, "Link this phone").click();
      await p.waitForTimeout(500);
      await reveal(p.getByText("Talk through your phone", { exact: true }), 260);
    },
    marks: {
      1: { find: (p) => button(p, "Open the watch link app"), side: "left" },
      2: { find: (p) => button(p, "Unlink Pixel 8"), side: "left" },
    },
  },
  {
    id: "watch-wifi-add",
    height: 1500,
    go: async (p) => {
      await p.route(/\/api\/devices$/, (route) =>
        route.fulfill({
          json: {
            talkReady: true,
            visible: true,
            devices: [
              {
                id: "d1",
                name: "Watch",
                model: "Waveshare watch board",
                createdAt: new Date(Date.now() - 86_400_000).toISOString(),
                lastSeenAt: new Date().toISOString(),
                connected: true,
                wifi: { networks: ["Home"], inUse: "Home" },
              },
            ],
          },
        }),
      );
      await appsTab(p, /Account/);
      await button(p, "Add a Wi-Fi to Watch").click();
      await p.waitForTimeout(300);
      await reveal(p.getByText("Wi-Fi on the watch", { exact: true }), 330);
      await p.getByLabel("Wi-Fi name").pressSequentially("Pixel hotspot");
      await p.getByLabel(/^Password/).pressSequentially("orange-kite-42");
      await p.waitForTimeout(300);
    },
    marks: {
      1: { find: (p) => p.getByLabel("Wi-Fi name"), side: "inside-right" },
      2: { find: (p) => p.getByLabel(/^Password/), side: "inside-right" },
      3: { find: (p) => button(p, "Save to the watch"), side: "top-right" },
    },
  },
  {
    id: "backdrop",
    // Tall enough to show every group down to No backdrop: marks never scroll.
    height: 2300,
    backdrop: "beach-sunset",
    go: async (p) => {
      await button(p, "Menu").click();
      await p.waitForTimeout(1200);
      await p.getByRole("button", { name: /^Backdrop/ }).click();
      await p.waitForTimeout(2500);
    },
    marks: {
      2: (p) => p.getByRole("radio", { name: "City lights" }),
      3: (p) => p.getByRole("checkbox", { name: /^Hold still/ }),
      4: (p) => p.getByRole("radio", { name: "No backdrop" }),
    },
  },
  {
    id: "models",
    height: 1300,
    go: async (p) => {
      // The admin's card: shown as on a server with OpenRouter set up.
      await p.route(/\/api\/me$/, async (route) => {
        const real = await (await route.fetch()).json();
        await route.fulfill({ json: { ...real, role: "admin" } });
      });
      const pick = (model, effort) => ({ model, effort });
      const sol = "openrouter/openai/gpt-6.1-sol";
      const flash = "openrouter/deepseek/deepseek-v4.1-flash";
      const row = (job, choice, serverModel) => ({
        job,
        choice,
        saved: false,
        recommended: choice,
        serverModel,
        using: choice.model,
        lastCall: { ok: true, at: new Date(Date.now() - 300_000).toISOString() },
      });
      await p.route(/\/api\/models$/, (route) =>
        route.fulfill({
          json: {
            ready: true,
            jobs: [
              row("chat", pick(sol, "high"), "anthropic/claude-sonnet-5"),
              row("background", pick(sol, "medium"), "anthropic/claude-haiku-4-5-20251001"),
              row("simple", pick(flash, "low"), "anthropic/claude-haiku-4-5-20251001"),
              row("voice", pick("server", "low"), "anthropic/claude-haiku-4-5-20251001"),
            ],
          },
        }),
      );
      await p.reload();
      await p.waitForTimeout(3500);
      // A job waiting on the sample person pops up in the corner; it would cover the card.
      const close = p.getByRole("button", { name: "Close. It stays under Updates." });
      if (await close.count()) await close.first().click();
      await appsTab(p, /Money/);
      await reveal(p.getByText("AI models", { exact: true }).first());
    },
    marks: {
      2: (p) => button(p, "Change the model for Chat"),
      3: (p) => button(p, "Put everything back on Claude"),
    },
  },
  {
    id: "callvoice",
    height: 1150,
    go: async (p) => {
      // Shown as for someone on the new voice, with the voice service's choices.
      const voice = (id, description) => ({ id, description });
      await p.route(/\/api\/call-voices$/, (route) =>
        route.fulfill({
          json: {
            onNewVoice: true,
            chosen: "Ashley",
            voices: [
              voice("Ashley", "A woman’s voice, warm and natural"),
              voice("Deborah", "A woman’s voice, gentle and elegant"),
              voice("Olivia", "A woman’s voice, bright and British"),
              voice("Elizabeth", "A woman’s voice, clear and steady"),
              voice("Dennis", "A man’s voice, calm and friendly"),
              voice("Alex", "A man’s voice, lively and expressive"),
              voice("Theodore", "A man’s voice, deep and unhurried"),
              voice("Ronald", "A man’s voice, confident and British"),
            ],
          },
        }),
      );
      await p.reload();
      await p.waitForTimeout(3500);
      await appsTab(p, /Agent/);
      await reveal(p.getByText("Voice on live calls", { exact: true }).first());
    },
    marks: {
      2: (p) => button(p, "Play Theodore"),
    },
  },
  {
    id: "agent",
    height: 1640,
    go: (p) => appsTab(p, /Agent/),
    marks: {
      2: (p) => p.getByRole("radiogroup", { name: "Character" }),
      3: (p) => p.getByRole("radiogroup", { name: "Neddy’s eyes" }),
      4: { find: (p) => p.getByLabel("Name"), side: "inside-right" },
      5: { find: (p) => button(p, "Save name and settings"), side: "inside-right" },
    },
  },
  {
    // Voice settings: the microphone and speaker lists. Mocked: this headless browser has no devices.
    id: "audiodevices",
    height: 1500,
    go: async (p) => {
      await p.addInitScript(() => {
        const device = (kind, label, deviceId) => ({
          kind,
          label,
          deviceId,
          groupId: label,
          toJSON() {
            return this;
          },
        });
        navigator.mediaDevices.enumerateDevices = async () => [
          device("audioinput", "Default", "default"),
          device("audioinput", "Speakerphone", "mic-speaker"),
          device("audioinput", "Headset earpiece", "mic-ear"),
          device("audioinput", "Bluetooth headset", "mic-bt"),
          device("audiooutput", "Default", "default"),
          device("audiooutput", "Speakerphone", "out-speaker"),
          device("audiooutput", "Bluetooth headset", "out-bt"),
        ];
        if (!("setSinkId" in HTMLMediaElement.prototype))
          HTMLMediaElement.prototype.setSinkId = async () => {};
      });
      await p.reload();
      await appsTab(p, /Agent/);
      await p.getByRole("radio", { name: "Bluetooth headset" }).nth(1).waitFor({ timeout: 30000 });
      await p.getByRole("radio", { name: "Bluetooth headset" }).first().click();
      await p.getByRole("radio", { name: "Bluetooth headset" }).nth(1).click();
      // The page scrolls inside its own container: bring the lists up.
      await p.evaluate(() => {
        const label = [...document.querySelectorAll("div, span")].find(
          (n) => n.children.length === 0 && n.textContent === "Microphone",
        );
        label?.scrollIntoView({ block: "start" });
      });
      await p.waitForTimeout(800);
    },
    marks: {
      1: {
        find: (p) => p.getByRole("radio", { name: "Bluetooth headset" }).first(),
        side: "inside-right",
      },
      2: {
        find: (p) => p.getByRole("radio", { name: "Bluetooth headset" }).nth(1),
        side: "inside-right",
      },
    },
  },
  {
    id: "files",
    go: async (p) => {
      await viaMenu(p, "Files");
      await p.waitForTimeout(2000);
    },
    marks: {
      1: (p) => p.getByRole("button", { name: "Menu", exact: true }).first(),
      2: (p) => button(p, /^List/),
      3: words((p) => p.getByText(/^Saved by/).first()),
    },
  },
  {
    // Needs meetings on the server (SONIOX_API_KEY set; a few recorded with stand-ins).
    id: "meetings",
    go: async (p) => {
      const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
      const meeting = (id, title, minutes, seconds) => ({
        id,
        kind: "meeting",
        title,
        status: "done",
        startedAt: ago(minutes),
        endedAt: ago(minutes - seconds / 60),
        seconds,
        summary: "",
        decisions: [],
        actionItems: [],
        speakers: {},
        audio: false,
      });
      await p.route(/\/api\/meetings$/, (route) =>
        route.fulfill({
          json: {
            available: true,
            allowance: { usedMinutes: 95, limitHours: 10, leftSeconds: 30300 },
            meetings: [
              meeting("help-m1", "Kitchen remodel kickoff", 1500, 2880),
              meeting("help-m2", "Weekly team check-in", 4300, 1800),
            ],
          },
        }),
      );
      await viaMenu(p, "Files");
      await p.waitForTimeout(2500);
    },
    marks: {
      1: (p) => button(p, "Record a meeting"),
      3: words((p) => p.getByRole("heading", { name: "Meetings", exact: true })),
      4: (p) => button(p, /^Open .* Ready|^Open /),
    },
  },
  {
    // An opened meeting with its recording: play it, or download it as an MP3. Mocked: the meeting
    // (its audio is kept, and the server can make an MP3).
    id: "meetingmp3",
    go: async (p) => {
      const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
      const meeting = {
        id: "help-m1",
        kind: "meeting",
        title: "Kitchen remodel kickoff",
        status: "done",
        startedAt: ago(1500),
        endedAt: ago(1452),
        seconds: 2880,
        summary: "They agreed the budget and a start date, and who orders what.",
        decisions: ["Start on March 3"],
        actionItems: [],
        speakers: {},
        words: 5400,
        audio: true,
        audioUntil: new Date(Date.now() + 29 * 86_400_000).toISOString(),
        mp3: true,
        segments: [],
        gaps: [],
        audioParts: [{ index: 0, url: "http://127.0.0.1:8787/help-audio" }],
      };
      await p.route(/\/api\/meetings$/, (route) =>
        route.fulfill({
          json: {
            available: true,
            allowance: { usedMinutes: 95, limitHours: 10, leftSeconds: 30300 },
            meetings: [{ ...meeting, segments: undefined, audioParts: undefined }],
          },
        }),
      );
      await p.route(/\/api\/meetings\/help-m1$/, (route) => route.fulfill({ json: meeting }));
      await viaMenu(p, "Files");
      await p.waitForTimeout(2500);
      await p
        .getByRole("button", { name: /^Open Kitchen remodel kickoff/ })
        .first()
        .click();
      await button(p, "Download as MP3").waitFor({ timeout: 20000 });
      await p.waitForTimeout(800);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: (p) => button(p, "Download as MP3"),
      2: words((p) => p.getByText(/^The audio and its MP3 are kept until/)),
    },
  },
  {
    // An opened meeting's words, with the button that saves them as a text file. Mocked: the meeting.
    id: "meetingtranscript",
    go: async (p) => {
      const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
      const meeting = {
        id: "help-m1",
        kind: "meeting",
        title: "Kitchen remodel kickoff",
        status: "done",
        startedAt: ago(1500),
        endedAt: ago(1452),
        seconds: 2880,
        summary: "They agreed the budget and a start date.",
        decisions: [],
        actionItems: [],
        speakers: { 1: "Dana" },
        words: 5400,
        audio: false,
        segments: [
          {
            speaker: "1",
            start: 0,
            end: 6000,
            text: "So the island gives you the prep space you wanted.",
          },
          {
            speaker: "2",
            start: 7000,
            end: 11000,
            text: "Let’s do the island. What does that do to the number?",
          },
          { speaker: "1", start: 12000, end: 16000, text: "With quartz, about thirty-eight." },
        ],
        gaps: [],
        audioParts: [],
      };
      await p.route(/\/api\/meetings$/, (route) =>
        route.fulfill({
          json: {
            available: true,
            allowance: { usedMinutes: 95, limitHours: 10, leftSeconds: 30300 },
            meetings: [{ ...meeting, segments: undefined, audioParts: undefined }],
          },
        }),
      );
      await p.route(/\/api\/meetings\/help-m1$/, (route) => route.fulfill({ json: meeting }));
      await viaMenu(p, "Files");
      await p.waitForTimeout(2500);
      await p
        .getByRole("button", { name: /^Open Kitchen remodel kickoff/ })
        .first()
        .click();
      await button(p, "Download transcript").waitFor({ timeout: 20000 });
      await p.waitForTimeout(800);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      // Both buttons: Copy for pasting, Download for a file.
      1: { find: (p) => button(p, "Copy transcript").locator(".."), side: "top-right" },
      2: { find: (p) => button(p, /^Speaker 2\. Change this name/), side: "top-right" },
    },
  },
  {
    // Rehearse a talk: the part, what it's about, the goal. Mocked: the last rehearsal's row.
    id: "rehearse",
    go: async (p) => {
      await p.route(/\/api\/rehearsals\/latest$/, (route) =>
        route.fulfill({
          json: {
            rehearsal: {
              id: "help-rehearsal",
              at: new Date().toISOString(),
              state: "done",
              who: "my landlord",
              about: "",
              goal: "",
            },
          },
        }),
      );
      await button(p, "Attach a document").click();
      await p.getByRole("button", { name: "Rehearse a talk" }).click();
      await p.getByText("Rehearse a talk", { exact: true }).first().waitFor({ timeout: 20000 });
      await p.getByRole("button", { name: "My boss" }).click();
      await p
        .getByLabel("What’s it about?")
        .pressSequentially("Asking for a raise after a year of extra work", { delay: 5 });
      await p.getByLabel("What do you want out of it?").pressSequentially("A yes, or a date", {
        delay: 5,
      });
      await p.waitForTimeout(800);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: words((p) => p.getByText("Who is Neddy playing?", { exact: true })),
      2: words((p) => p.getByText("What’s it about?", { exact: true })),
      3: (p) => button(p, "Start rehearsal"),
    },
  },
  {
    // A finished rehearsal's scorecard. Mocked: the numbers and the coach's tips.
    id: "rehearsescore",
    height: 1000,
    go: async (p) => {
      const card = {
        state: "done",
        who: "my boss",
        about: "Asking for a raise after a year of extra work",
        goal: "A yes, or a date",
        stats: {
          words: 214,
          speakingSeconds: 96,
          pace: 134,
          turns: 6,
          longestTurn: 61,
          fillers: [
            { word: "um", count: 3 },
            { word: "you know", count: 2 },
          ],
          softeners: [
            { word: "just", count: 4 },
            { word: "sorry", count: 1 },
          ],
          seconds: 204,
        },
        coaching: {
          outcome: "You got a date to talk again, though not a yes.",
          wentWell:
            "You opened with what you’d taken on this year, and you stayed calm when they pushed back.",
          tips: [
            "Say the number you want before they ask for it.",
            "Try “I’d like” instead of “I was just hoping”.",
            "Pause after your ask and let them answer.",
          ],
        },
      };
      await p.route(/\/api\/voice\/live\/help-rehearsal\/rehearsal$/, (route) =>
        route.fulfill({ json: { rehearsal: card } }),
      );
      await p.route(/\/api\/rehearsals\/latest$/, (route) =>
        route.fulfill({
          json: { rehearsal: { ...card, id: "help-rehearsal", at: new Date().toISOString() } },
        }),
      );
      await button(p, "Attach a document").click();
      await p.getByRole("button", { name: "Rehearse a talk" }).click();
      await p.getByRole("button", { name: /Last time/ }).click();
      await p.getByText("The numbers", { exact: true }).waitFor({ timeout: 20000 });
      await p.getByText("Next time", { exact: true }).waitFor({ timeout: 20000 });
      await p.waitForTimeout(800);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: words((p) => p.getByText("The numbers", { exact: true })),
      2: words((p) => p.getByText("Next time", { exact: true })),
      3: (p) => button(p, "Try again"),
    },
  },
  {
    // A sorted brain dump: its things to add, ticked, and Add. Mocked: the list and the one page.
    id: "braindump",
    go: async (p) => {
      const at = new Date(Date.now() + 86_400_000);
      at.setHours(9, 0, 0, 0);
      const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}T09:00`;
      const meeting = {
        id: "help-dump",
        kind: "dump",
        title: "Weekend errands",
        status: "done",
        startedAt: new Date(Date.now() - 600_000).toISOString(),
        endedAt: new Date(Date.now() - 480_000).toISOString(),
        seconds: 118,
        summary:
          "Things to sort out before the weekend, a trip to plan and a note about work hours.",
        decisions: [],
        actionItems: [],
        speakers: {},
        audio: false,
        dump: [
          { id: "d1", kind: "reminder", text: "Call the plumber", at: local },
          { id: "d2", kind: "task", text: "Find three hotels in Austin under $200 for March" },
          { id: "d3", kind: "note", text: "Try the new bakery on Main Street" },
          {
            id: "d4",
            kind: "fact",
            text: "Works weekdays 7 to 3",
            key: "work.hours",
            value: "Weekdays 7 to 3",
          },
        ],
        segments: [],
        gaps: [],
        audioParts: [],
      };
      await p.route(/\/api\/meetings$/, (route) =>
        route.fulfill({
          json: {
            available: true,
            allowance: { usedMinutes: 2, limitHours: 10, leftSeconds: 35000 },
            meetings: [meeting],
          },
        }),
      );
      await p.route(/\/api\/meetings\/help-dump$/, (route) => route.fulfill({ json: meeting }));
      await viaMenu(p, "Files");
      await p.waitForTimeout(2500);
      await p
        .getByRole("button", { name: /^Open Weekend errands/ })
        .first()
        .click();
      await p.getByText("Ready to add", { exact: true }).waitFor({ timeout: 20000 });
      await p.waitForTimeout(800);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: words((p) => p.getByText("Ready to add", { exact: true })),
      2: { find: (p) => p.getByRole("checkbox").nth(1), side: "top-right" },
      3: (p) => button(p, /^Add all 4|^Add \d+ chosen/),
    },
  },
  {
    // The recorder while the server refuses every piece: a fake microphone and recorder, and a
    // server that answers each piece with the words the real one uses.
    id: "recordertrouble",
    start: "home",
    go: async (p) => {
      const words =
        "The server can’t save this recording right now. It’s kept on this device and sent again when it can.";
      await p.route(/\/api\/meetings$/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              json: {
                available: true,
                allowance: { usedMinutes: 0, limitHours: 10, leftSeconds: 36000 },
                meetings: [],
              },
            })
          : route.fulfill({
              status: 201,
              json: { meeting: { id: "help-rec", title: "Meeting at 9:34 AM" }, maxSeconds: 14400 },
            }),
      );
      await p.route(/\/api\/meetings\/help-rec\/chunks\//, (route) =>
        route.fulfill({ status: 503, json: { error: words } }),
      );
      await p.evaluate(() => {
        class FakeRecorder extends EventTarget {
          static isTypeSupported() {
            return true;
          }
          state = "inactive";
          start() {
            this.state = "recording";
            this.timer = setInterval(
              () =>
                this.ondataavailable?.({
                  data: new Blob(["piece".repeat(400)], { type: "audio/webm" }),
                }),
              1200,
            );
          }
          stop() {
            clearInterval(this.timer);
            this.state = "inactive";
            this.dispatchEvent(new Event("stop"));
          }
        }
        window.MediaRecorder = FakeRecorder;
      });
      await button(p, /Record a meeting/).click();
      await p.getByText("Not reaching the server").first().waitFor({ timeout: 30000 });
      await p.waitForTimeout(1200);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: words((p) => p.getByText("Not reaching the server").last()),
      2: words((p) => p.getByText(/^Your recording is safe on this device/).first()),
      3: (p) => button(p, /^Stop recording/),
    },
  },
  {
    // Goals › Tracking › A web page, with "Something I describe" chosen and filled in.
    id: "watchdescribe",
    height: 1250,
    go: async (p) => {
      await viaMenu(p, "Goals");
      await p.waitForTimeout(1500);
      await button(p, "Track something new").click();
      await button(p, "A web page").click();
      await button(p, "Something I describe").click();
      await p.getByLabel("What are you watching?").pressSequentially("Shirt in medium");
      await p.getByLabel("Public page URL").pressSequentially("https://shop.example/tee");
      await p
        .getByLabel("What should I look for?")
        .pressSequentially("The medium is back in stock");
      await p.waitForTimeout(600);
    },
    clip: (p) => p.getByRole("dialog").first(),
    marks: {
      1: (p) => button(p, "Something I describe"),
      2: { find: (p) => p.getByLabel("What should I look for?"), side: "inside-right" },
      3: (p) => button(p, "Start tracking"),
    },
  },
  {
    // Home's "Email Neddy" card: the address to forward mail to, with Copy and Save contact card.
    id: "agentaddress",
    start: "home",
    go: async (p) => {
      await p.route(/\/api\/agent-email$/, (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              json: {
                configured: true,
                address: "muse@agent.example",
                allowedSenders: ["sam@example.com"],
                recent: [],
              },
            })
          : route.fallback(),
      );
      await p.reload();
      await p.getByText("muse@agent.example").first().waitFor({ timeout: 30000 });
      // Home scrolls inside its own container: bring the card up out from under the Talk bar.
      await p.evaluate(() => {
        const heading = [...document.querySelectorAll('[role="heading"]')].find((h) =>
          /^Email /.test(h.textContent ?? ""),
        );
        heading?.scrollIntoView({ block: "start" });
      });
      await p.waitForTimeout(800);
    },
    marks: {
      1: words((p) => p.getByText("muse@agent.example").first()),
      2: (p) => button(p, "Copy"),
      3: { find: (p) => button(p, "Save contact"), side: "top-right" },
    },
  },
  {
    // The Receipt box's Check it card: a Target receipt read clearly, with Return window kept. The
    // sticky File it bar is inside the picture, so the viewport is as tall as the sheet.
    id: "receipts",
    start: "home",
    height: 1220,
    go: async (p) => {
      const local = (offsetDays) => {
        const d = new Date();
        d.setDate(d.getDate() + offsetDays);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      // A made-up Target receipt, drawn on a canvas in the page (no real photo, no real store data).
      const photoUrl = await p.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 300;
        canvas.height = 420;
        const c = canvas.getContext("2d");
        c.fillStyle = "#ECE6DA";
        c.fillRect(0, 0, 300, 420);
        c.fillStyle = "#fff";
        c.fillRect(40, 14, 220, 392);
        c.fillStyle = "#222";
        c.font = "bold 17px monospace";
        c.textAlign = "center";
        c.fillText("TARGET", 150, 46);
        c.font = "11px monospace";
        const lines = [
          ["BATH TOWEL 2PK", "19.99"],
          ["LAUNDRY BASKET", "12.99"],
          ["LED BULBS 4PK", "8.49"],
          ["SHOWER CURTAIN", "14.99"],
          ["DISH SOAP", "3.79"],
          ["SUBTOTAL", "60.25"],
          ["TAX", "1.02"],
        ];
        lines.forEach(([a, b], i) => {
          c.textAlign = "left";
          c.fillText(a, 54, 84 + i * 24);
          c.textAlign = "right";
          c.fillText(b, 246, 84 + i * 24);
        });
        c.font = "bold 15px monospace";
        c.textAlign = "left";
        c.fillText("TOTAL", 54, 276);
        c.textAlign = "right";
        c.fillText("61.27", 246, 276);
        c.font = "11px monospace";
        c.textAlign = "left";
        c.fillText("VISA ****4821", 54, 312);
        return canvas.toDataURL("image/png");
      });
      const target = {
        id: "help-target",
        status: "to-check",
        merchant: "Target",
        date: local(0),
        total: 61.27,
        candidates: [],
        tax: 1.02,
        currency: "USD",
        category: "Home",
        paidLast4: "4821",
        keepFor: ["Return window"],
        returnDays: 30,
        returnBy: local(30),
        returnState: "open",
        returnPolicy: "Returns within 30 days with a receipt.",
        warranty: false,
        note: "",
        unsure: [],
        fileId: "help-target-file",
        source: "photo",
        autoFiled: false,
        edited: false,
        createdAt: new Date().toISOString(),
      };
      await p.route(/\/api\/receipt-box(\/[^?]*)?(\?.*)?$/, (route) => {
        const path = new URL(route.request().url()).pathname.replace(/^\/api\/receipt-box\/?/, "");
        if (route.request().method() === "GET" && path === "")
          return route.fulfill({
            json: {
              available: true,
              receipts: [target],
              toCheck: 1,
              filedCount: 0,
              filedThisMonth: 0,
              monthTotal: 0,
              closingSoon: [],
              autoFile: { on: false, offer: false },
            },
          });
        if (route.request().method() === "GET" && path === target.id)
          return route.fulfill({ json: { receipt: target, photoUrl } });
        return route.fulfill({ json: target });
      });
      await p.reload();
      await p
        .getByRole("button", { name: /to check\. Check it/ })
        .first()
        .waitFor({ timeout: 30000 });
      await p
        .getByRole("button", { name: /to check\. Check it/ })
        .first()
        .click();
      await p.getByRole("button", { name: "File it" }).waitFor({ timeout: 15000 });
      await p.waitForTimeout(1500);
    },
    marks: {
      1: {
        find: (p) => p.getByRole("button", { name: /^Store: Target/ }),
        also: (p) => p.getByRole("button", { name: /^Total: / }),
        side: "corner",
      },
      2: (p) => p.getByRole("button", { name: /^Category: Home/ }),
      // The whole "Keep it for" block: its heading and every tag.
      3: (p) => p.getByText("Keep it for", { exact: true }).first().locator("xpath=../.."),
      4: (p) => p.getByRole("button", { name: "File it" }),
      5: {
        find: (p) => p.getByRole("button", { name: "Check later" }),
        also: (p) => p.getByRole("button", { name: /not a receipt/i }),
        side: "corner",
      },
    },
  },
  {
    // "Add the receipt for Marlow's Tavern?": the Receipt box opened from the notice after a
    // restaurant charge on the card, with one filed receipt below.
    id: "receipt-prompts",
    start: "home",
    go: async (p) => {
      const local = (offsetDays) => {
        const d = new Date();
        d.setDate(d.getDate() + offsetDays);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const nudge = {
        id: "card:help-1",
        source: "card",
        merchant: "Marlow’s Tavern",
        amount: 48.2,
        currency: "USD",
        day: local(-1),
        status: "asked",
      };
      const filed = {
        id: "help-filed",
        status: "filed",
        merchant: "Thai Spice",
        date: local(-3),
        total: 32.4,
        candidates: [],
        tax: 2.4,
        currency: "USD",
        category: "Dining",
        paidLast4: null,
        keepFor: [],
        returnDays: null,
        returnBy: null,
        returnState: "open",
        returnPolicy: null,
        warranty: false,
        note: "",
        unsure: [],
        fileId: "help-filed-file",
        source: "email",
        email: { app: "gmail", from: "DoorDash", subject: "Order Confirmation from Thai Spice" },
        autoFiled: true,
        edited: false,
        createdAt: new Date().toISOString(),
        filedAt: new Date().toISOString(),
      };
      await p.route(/\/api\/receipt-box(\/[^?]*)?(\?.*)?$/, (route) => {
        const path = new URL(route.request().url()).pathname.replace(/^\/api\/receipt-box\/?/, "");
        if (path.startsWith("nudges/")) return route.fulfill({ json: { nudge } });
        if (route.request().method() === "GET" && path === "")
          return route.fulfill({
            json: {
              available: true,
              receipts: [filed],
              toCheck: 0,
              filedCount: 1,
              filedThisMonth: 1,
              monthTotal: 32.4,
              closingSoon: [],
              autoFile: { on: false, offer: false },
            },
          });
        return route.fulfill({ json: { receipt: filed, photoUrl: null } });
      });
      await p.goto(`${APP}?receipt=${encodeURIComponent(nudge.id)}`);
      await p.getByRole("button", { name: "Snap it", exact: true }).waitFor({ timeout: 30000 });
      await p.waitForTimeout(1200);
    },
    marks: {
      1: {
        find: (p) => p.getByRole("heading", { name: /Add the receipt for/ }),
        side: "top-right",
      },
      2: {
        find: (p) => p.getByRole("button", { name: "Snap it", exact: true }),
        side: "inside-right",
      },
      3: {
        find: (p) => p.getByRole("button", { name: "No receipt", exact: true }),
        side: "top-right",
      },
    },
  },
];

/**
 * A mark on words rather than a control: the ring fits the words themselves (not the whole row
 * they sit in) and the number goes beside them, so it never covers them.
 */
function words(find) {
  return { find, side: "left", tight: true };
}

/** The box around an element's words, or the element's own box. */
async function boxOf(locator, tight) {
  if (!tight) return locator.boundingBox({ timeout: 2000 });
  await locator.waitFor({ timeout: 2000 });
  return locator.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
}

/** Rings and numbered marks on the controls a topic's steps name. */
async function mark(page, marks) {
  const boxes = [];
  for (const [number, mark] of Object.entries(marks)) {
    const { find, side, tight, also } =
      typeof mark === "function" ? { find: mark, side: "corner", tight: false } : mark;
    try {
      // Never scrolls: each shot's own steps put the screen where it should be, and a scroll
      // here would move the marks already placed.
      let box = await boxOf(find(page), tight);
      // `also`: one ring around two things that belong together (the agent and the chat button).
      const other = also && box ? await boxOf(also(page), tight) : undefined;
      if (box && other) {
        const x = Math.min(box.x, other.x);
        const y = Math.min(box.y, other.y);
        box = {
          x,
          y,
          width: Math.max(box.x + box.width, other.x + other.width) - x,
          height: Math.max(box.y + box.height, other.y + other.height) - y,
        };
      }
      const height = page.viewportSize()?.height ?? HEIGHT;
      if (box && box.y + box.height > 0 && box.y < height) boxes.push({ number, side, ...box });
      else console.warn(`  mark ${number}: not on screen`);
    } catch (error) {
      console.warn(`  mark ${number}: ${error.message.split("\n")[0]}`);
    }
  }
  await page.evaluate((boxes) => {
    for (const node of document.querySelectorAll("[data-help-mark]")) node.remove();
    const width = window.innerWidth;
    for (const box of boxes) {
      const ring = document.createElement("div");
      ring.dataset.helpMark = "";
      Object.assign(ring.style, {
        position: "fixed",
        left: `${box.x - 4}px`,
        top: `${box.y - 4}px`,
        width: `${box.width + 8}px`,
        height: `${box.height + 8}px`,
        border: "2.5px solid #1473C8",
        borderRadius: "14px",
        boxShadow: "0 0 0 2px rgba(255,255,255,0.85)",
        zIndex: 2147483646,
        pointerEvents: "none",
      });
      const badge = document.createElement("div");
      badge.dataset.helpMark = "";
      badge.textContent = box.number;
      // Outside the ring's top-left corner (only the number's corner touches it); beside words
      // ("left", or after them when there's no room before); inside a box's empty right end
      // ("inside-right", for a field with its label just above); or off its top-right corner
      // ("top-right", when words sit at its top-left). Never over what it points at.
      const middle = box.y + box.height / 2 - 14;
      const [left, top] =
        box.side === "inside-right"
          ? [box.x + box.width - 36, middle]
          : box.side === "top-right"
            ? [box.x + box.width - 4, box.y - 28]
            : box.side === "left"
              ? [box.x > 40 ? box.x - 38 : box.x + box.width + 10, middle]
              : [box.x - 28, box.y - 28];
      Object.assign(badge.style, {
        position: "fixed",
        left: `${Math.min(Math.max(left, 2), width - 32)}px`,
        top: `${Math.max(top, 2)}px`,
        width: "28px",
        height: "28px",
        borderRadius: "14px",
        background: "#1473C8",
        color: "#FFFFFF",
        font: "800 15px/24px system-ui, sans-serif",
        textAlign: "center",
        border: "2px solid #FFFFFF",
        boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
        zIndex: 2147483647,
        pointerEvents: "none",
      });
      document.body.append(ring, badge);
    }
  }, boxes);
}

function toWebp(png, file) {
  execFileSync("python3", [
    "-c",
    [
      "import sys",
      "from PIL import Image",
      "im = Image.open(sys.argv[1]).convert('RGB')",
      `w = ${PICTURE_WIDTH}`,
      "im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)",
      "im.save(sys.argv[2], 'WEBP', quality=74, method=6)",
      "print(im.width, im.height)",
    ].join("\n"),
    png,
    file,
  ]);
  const [width, height] = execFileSync("python3", [
    "-c",
    "import sys\nfrom PIL import Image\nprint(*Image.open(sys.argv[1]).size)",
    file,
  ])
    .toString()
    .trim()
    .split(" ")
    .map(Number);
  return { width, height };
}

const only = process.argv.slice(2);
const shots = only.length ? SHOTS.filter((shot) => only.includes(shot.id)) : SHOTS;
mkdirSync(OUT, { recursive: true });
const sizes = (() => {
  try {
    // One "  id: { width: 720, height: 1558 }," a line, as written below (not JSON).
    const text = readFileSync(SIZES, "utf8");
    return Object.fromEntries(
      [...text.matchAll(/^\s+"?([\w-]+)"?: \{ width: (\d+), height: (\d+) \},$/gm)].map(
        ([, id, width, height]) => [id, { width: Number(width), height: Number(height) }],
      ),
    );
  } catch {
    return {};
  }
})();
const executablePath =
  process.env.CHROMIUM_PATH ??
  (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const browser = await chromium.launch({ executablePath });
const failed = [];
for (const scheme of ["light", "dark"]) {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
    colorScheme: scheme,
  });
  for (const shot of shots) {
    console.log(`${shot.id} (${scheme})`);
    const state = {};
    const page = await open(context, state, shot.height, shot.backdrop, shot.start);
    try {
      await shot.go?.(page, state);
      // The floating New job button covers the bottom of most screens; only the shots about
      // it keep it.
      if (!shot.showNewJob)
        await page.evaluate(() => {
          for (const node of document.querySelectorAll('[aria-label="New job"]'))
            node.style.visibility = "hidden";
        });
      await mark(page, shot.marks ?? {});
      await page.waitForTimeout(300);
      const png = join(tmpdir(), `help-${shot.id}-${scheme}.png`);
      // A clipped picture takes in the numbers too, which can sit just outside what it shows.
      const part = shot.clip ? await shot.clip(page).boundingBox() : undefined;
      const area =
        part &&
        (await page.evaluate((part) => {
          let [left, top, right, bottom] = [
            part.x,
            part.y,
            part.x + part.width,
            part.y + part.height,
          ];
          for (const node of document.querySelectorAll("[data-help-mark]")) {
            const box = node.getBoundingClientRect();
            [left, top] = [Math.min(left, box.left), Math.min(top, box.top)];
            [right, bottom] = [Math.max(right, box.right), Math.max(bottom, box.bottom)];
          }
          return { x: left, y: top, width: right - left, height: bottom - top };
        }, part));
      await page.screenshot({
        path: png,
        ...(area
          ? {
              clip: {
                x: Math.max(area.x - 12, 0),
                y: Math.max(area.y - 12, 0),
                width: Math.min(area.width + 24, WIDTH),
                height: Math.min(area.height + 24, page.viewportSize()?.height ?? HEIGHT),
              },
            }
          : {}),
      });
      sizes[shot.id] = toWebp(png, join(OUT, `${shot.id}-${scheme}.webp`));
    } catch (error) {
      console.warn(`  failed: ${error.message.split("\n")[0]}`);
      failed.push(`${shot.id} (${scheme})`);
    } finally {
      await page.close();
    }
  }
  await context.close();
}
await browser.close();
const sorted = Object.fromEntries(Object.entries(sizes).sort(([a], [b]) => a.localeCompare(b)));
// One shot a line, as Biome formats it, so lint stays clean after a retake.
const lines = Object.entries(sorted).map(
  ([id, size]) =>
    `  ${/^[A-Za-z_$][\w$]*$/.test(id) ? id : JSON.stringify(id)}: { width: ${size.width}, height: ${size.height} },`,
);
writeFileSync(
  SIZES,
  `// Written by scripts/help-shots.mjs: each help screenshot's size, for its shape on the page.\nexport const HELP_SHOTS: Record<string, { width: number; height: number }> = {\n${lines.join("\n")}\n};\n`,
);
console.log(failed.length ? `Failed: ${failed.join(", ")}` : "All shots taken.");
