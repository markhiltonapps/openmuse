import { WorkerError } from "./errors.ts";

/**
 * Renders a page Neddy built (its own HTML, nothing fetched) at one or more widths in a throwaway
 * browser with no network, and reports what it measured and a picture of each. The api uses the
 * measurements to make the model fix what's wrong before the person sees the page.
 */
export interface RenderMetrics {
  width: number;
  height: number;
  overflowX: number;
  fontsLoaded: boolean;
  smallTargets: string[];
  lowContrast: string[];
  clipped: string[];
  /** Script errors seen while it loaded (and, for a gadget, when its middle was tapped). */
  errors?: string[];
  /** Visible elements on the first screen (0 is a blank page). */
  shown?: number;
  /** A gadget's play-through (play: true): what it did by itself, and what tapping it did. */
  played?: PlayReport;
}
/** How a gadget behaved when it was played like a person would (render with play: true). */
export interface PlayReport {
  /** Left alone for 3 s with a hand holding the phone, before anything was tapped: lines it spoke and sounds it started. */
  idleSays: number;
  idleSounds: number;
  /** Controls tapped one after another (buttons, tiles), and how many of those taps changed what's on the screen. */
  taps: number;
  changed: number;
  /** Left alone again for 4 s after the taps: lines spoken and sounds started by themselves. */
  afterSays: number;
  afterSounds: number;
  /** What was tapped, in order, with whether it changed anything (for the fix round). */
  steps: string[];
}
export interface RenderOptions {
  /** A gadget: buttons are measured as tap targets, and it is played through (left alone, every control tapped, left alone). */
  play?: boolean;
}
export interface RenderedPage {
  metrics: RenderMetrics;
  /** A JPEG of the whole page (the first 7000 px of a very long one), base64. */
  jpeg: string;
}

const MAX_HEIGHT = 7000;
let queue: Promise<unknown> = Promise.resolve();
/** Renders waiting or running. Past this the worker says it is busy instead of piling up. */
let pending = 0;
const MAX_PENDING = 3;
/** The most one render may take: a page that hangs is cut off and its browser closed. */
const RENDER_MS = 25_000;
const PLAY_MS = 55_000;
const within = <T>(work: Promise<T>, ms: number, what: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new WorkerError("RENDER_TIMEOUT", `${what} took too long.`, 504)),
      ms,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** Runs inside the page: measures what a reader would trip over. */
function measure([width, targets]: [number, string]) {
  const channel = (n: number) => {
    const s = n / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const parse = (css: string) => {
    const m = css.match(/rgba?\(([^)]+)\)/);
    if (!m) return undefined;
    const [r = 0, g = 0, b = 0, a = 1] = (m[1] as string)
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return { r, g, b, a };
  };
  const lum = (c: { r: number; g: number; b: number }) =>
    0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const backgroundOf = (el: Element) => {
    let node: Element | null = el;
    while (node) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0.6) return c;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const name = (el: Element) => {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
    return `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? `.${el.className.split(" ")[0]}` : ""} “${text}”`;
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };

  const smallTargets: string[] = [];
  for (const el of Array.from(document.querySelectorAll(targets))) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (el.matches(".links a") && width >= 600) continue;
    if (Math.min(r.width, r.height) < 44) smallTargets.push(name(el));
  }
  const lowContrast: string[] = [];
  const seen = new Set<string>();
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    if (!visible(el)) continue;
    const own = Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 1,
    );
    if (!own) continue;
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    if (!fg) continue;
    const bg = backgroundOf(el);
    const mixed = {
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    };
    const [hi, lo] = [lum(mixed), lum(bg)].sort((a, b) => b - a) as [number, number];
    const ratio = (hi + 0.05) / (lo + 0.05);
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const key = name(el);
    if (ratio < (large ? 3 : 4.5) && !seen.has(key)) {
      seen.add(key);
      lowContrast.push(`${key} (${ratio.toFixed(1)}:1)`);
    }
  }
  const clipped: string[] = [];
  for (const el of Array.from(document.querySelectorAll("h1,h2,h3,.btn,.chip,.tag,.brand__name"))) {
    if (visible(el) && el.scrollWidth > el.clientWidth + 2) clipped.push(name(el));
  }
  return {
    width,
    height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    overflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    fontsLoaded: Array.from(document.fonts as unknown as Iterable<FontFace>).every(
      (f) => f.status === "loaded",
    ),
    smallTargets,
    lowContrast,
    clipped,
    shown: Array.from(document.body.querySelectorAll("*")).filter((el) => {
      const r = el.getBoundingClientRect();
      return visible(el) && r.width * r.height > 400 && r.top < window.innerHeight;
    }).length,
  };
}

/** What the page shows, as one string: its words, and which controls are on, off or marked (a tapped square, a lit answer). */
const snapshot = () => {
  const parts: string[] = [document.body.innerText];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    parts.push(
      `${typeof el.className === "string" ? el.className : ""}|${(el as HTMLButtonElement).disabled ? "d" : ""}|${el.getAttribute("aria-pressed") ?? ""}|${el.hasAttribute("hidden") ? "h" : ""}`,
    );
  }
  return parts.join("\n");
};
const counts = () =>
  (window as unknown as { __play?: { says: number; sounds: number } }).__play ?? {
    says: 0,
    sounds: 0,
  };
/** A phone held in a hand for ms: gravity and a little shake, every 45 ms (what the app sends a gadget). */
async function handHeld(page: import("playwright").Page, ms: number) {
  await page.evaluate(async (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const n = () => (Math.random() - 0.5) * 0.6;
      const e = new Event("devicemotion") as Event & Record<string, unknown>;
      e.accelerationIncludingGravity = { x: 0.3 + n(), y: 6.9 + n(), z: 6.9 + n() };
      e.acceleration = { x: n(), y: n(), z: n() };
      window.dispatchEvent(e);
      await new Promise((r) => setTimeout(r, 45));
    }
  }, ms);
}
/**
 * Plays a gadget like a person would: leaves it alone in a hand for 3 s, taps every control it shows one after another (up to 16,
 * new ones included as they appear), noting whether each tap changed the screen, then leaves it alone again.
 */
/** Taps a point and says what it did: a tap that only plays a sound or speaks (a soundboard button) did something too. */
async function tapAndSee(page: import("playwright").Page, x: number, y: number): Promise<string> {
  const before = await page.evaluate(snapshot);
  const heard = await page.evaluate(counts);
  await page.mouse.click(x, y).catch(() => undefined);
  await page.waitForTimeout(700);
  const after = await page.evaluate(counts);
  if ((await page.evaluate(snapshot)) !== before) return "changed the screen";
  if (after.says > heard.says) return "spoke";
  if (after.sounds > heard.sounds) return "played a sound";
  return "nothing changed";
}

async function playThrough(page: import("playwright").Page, height: number): Promise<PlayReport> {
  await handHeld(page, 3000);
  const idle = await page.evaluate(counts);
  const steps: string[] = [];
  let taps = 0;
  let changed = 0;
  const done = new Set<string>();
  for (let i = 0; i < 16; i++) {
    const controls = await page.evaluate(() =>
      Array.from(document.querySelectorAll("button, [role=button], .g-tile, .g-big"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return (
            r.width > 0 &&
            r.height > 0 &&
            s.visibility !== "hidden" &&
            !(el as HTMLButtonElement).disabled
          );
        })
        .map((el, at) => {
          const r = el.getBoundingClientRect();
          const label = (
            (el as HTMLElement).innerText ||
            el.getAttribute("aria-label") ||
            el.className ||
            ""
          )
            .toString()
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 30);
          return { key: `${at}:${label}`, label, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }),
    );
    const next = controls.find((c) => !done.has(c.key) && c.y > 0 && c.y < height);
    if (!next) break;
    done.add(next.key);
    taps++;
    const result = await tapAndSee(page, next.x, next.y);
    if (result !== "nothing changed") changed++;
    steps.push(`${next.label || "a control"}: ${result}`);
  }
  if (taps === 0) {
    // Nothing to tap: the middle of the screen, where most people would tap.
    const result = await tapAndSee(page, 195, height / 2);
    if (result !== "nothing changed") changed++;
    steps.push(`the middle of the screen: ${result}`);
  }
  await page.waitForTimeout(1500); // whatever the last tap started (a spoken answer) finishes
  const settled = await page.evaluate(counts);
  await handHeld(page, 4000);
  const end = await page.evaluate(counts);
  return {
    idleSays: idle.says,
    idleSounds: idle.sounds,
    taps,
    changed,
    afterSays: end.says - settled.says,
    afterSounds: end.sounds - settled.sounds,
    steps,
  };
}

export async function renderPage(
  html: string,
  widths: number[],
  options: RenderOptions = {},
): Promise<RenderedPage[]> {
  if (!html.trim() || html.length > 1_000_000)
    throw new WorkerError("INVALID_BODY", "A page of at most 1 MB is required.", 400);
  const sizes = widths.filter((w) => Number.isInteger(w) && w >= 280 && w <= 2000).slice(0, 3);
  if (!sizes.length)
    throw new WorkerError("INVALID_BODY", "Give 1 to 3 widths between 280 and 2000.", 400);
  if (pending >= MAX_PENDING)
    throw new WorkerError(
      "BUSY",
      "The browser is busy drawing other pages. Try again in a minute.",
      503,
    );
  pending++;
  // One at a time: a render is a whole browser.
  const run = queue
    .catch(() => undefined)
    .then(async () => {
      const { chromium } = await import("playwright");
      const browser = await chromium.launch({
        headless: true,
        timeout: 25_000,
        ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
        env: {
          HOME: process.env.HOME ?? "/tmp",
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          LANG: "C.UTF-8",
        },
        args: ["--disable-extensions", "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND"],
      });
      try {
        const draw = async () => {
          const out: RenderedPage[] = [];
          for (const width of sizes) {
            const context = await browser.newContext({
              viewport: { width, height: width < 600 ? 844 : 800 },
              serviceWorkers: "block",
              javaScriptEnabled: true,
            });
            // The page is its own world: anything that tries to leave it is refused.
            await context.route("**/*", (route) =>
              /^(data|about|blob):/.test(route.request().url()) ? route.continue() : route.abort(),
            );
            const page = await context.newPage();
            // Count what the gadget says and plays (the kit falls back to the browser's own voice and Web Audio here, with no app
            // around it). The counters go into the page itself: setContent reuses the blank page, so an init script doesn't reach it.
            const content = options.play ? withPlayCounters(html) : html;
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message.slice(0, 300)));
            page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
            await page.setContent(content, { waitUntil: "load", timeout: 15_000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(options.play ? 400 : 150);
            // tsx's compiler wraps named functions in a helper the page doesn't have; give it a stand-in.
            await page.evaluate("globalThis.__name = (fn) => fn");
            const metrics = (await page.evaluate(measure, [
              width,
              options.play ? "button, .g-big, .g-tile" : ".btn, .links a, .brand",
            ] as [number, string])) as RenderMetrics;
            if (options.play) {
              metrics.played = await playThrough(page, width < 600 ? 844 : 800);
              metrics.errors = errors;
            } else if (errors.length) metrics.errors = errors;
            const jpeg = await page.screenshot({
              type: "jpeg",
              quality: 72,
              fullPage: true,
              clip: { x: 0, y: 0, width, height: Math.min(metrics.height, MAX_HEIGHT) },
            });
            out.push({ metrics, jpeg: jpeg.toString("base64") });
            await context.close();
          }
          return out;
        };
        // A gadget's play-through takes ~20 s on its own (left alone, tapped through, left alone again).
        return await within(draw(), options.play ? PLAY_MS : RENDER_MS, "Drawing the page");
      } finally {
        await browser.close().catch(() => undefined);
      }
    })
    .finally(() => {
      pending--;
    });
  queue = run;
  return run;
}

/** Runs inside the page, before the gadget's own scripts: counts what it says and plays. Plain page script (not a function's
 * source), so the build's helpers never end up in the page. */
const PLAY_COUNTERS = `(function(){
  var w = window; w.__play = { says: 0, sounds: 0 };
  try {
    window.speechSynthesis.speak = function(u){
      w.__play.says++;
      setTimeout(function(){ if (u.onend) u.onend(new Event("end")); }, 900);
    };
  } catch (e) { /* No speech here: says still finish by the kit's own timeout. */ }
  var A = window.AudioContext;
  if (A) {
    var osc = A.prototype.createOscillator, buf = A.prototype.createBufferSource, last = 0;
    // One sound is many oscillators started together: count starts more than 120 ms apart.
    var sound = function(){ var now = performance.now(); if (now - last > 120) w.__play.sounds++; last = now; };
    A.prototype.createOscillator = function(){ sound(); return osc.call(this); };
    A.prototype.createBufferSource = function(){ sound(); return buf.call(this); };
  }
})();`;

/** The gadget's page with the counters running before any of its own scripts. */
export function withPlayCounters(html: string): string {
  const script = `<script>${PLAY_COUNTERS}</script>`;
  // After the doctype (anything before it puts the page in quirks mode, which changes its layout).
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + script + html.slice(at);
}
