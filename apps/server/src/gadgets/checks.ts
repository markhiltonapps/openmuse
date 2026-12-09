import { Script } from "node:vm";
import type { GadgetParts } from "./kit.ts";

/**
 * What a gadget must pass before anyone sees it. Safety is an allow-list in spirit: the sandbox already
 * blocks the network, so these catch what would make a gadget break there (storage throws, eval is
 * refused) or try to leave it, plus code that doesn't even parse. `safety` problems are never handed
 * back, whatever else is right.
 */
export interface GadgetProblem {
  message: string;
  safety?: boolean;
}

const NETWORK =
  /\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|sendBeacon|RTCPeerConnection)\b|\bimport\s*\(/;
const STORAGE = /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/;
const EVAL =
  /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(|setTimeout\s*\(\s*["'`]|setInterval\s*\(\s*["'`]/;
const DIALOGS = /\b(?:window\.)?(alert|confirm|prompt)\s*\(/;
const LEAVES =
  /\bwindow\.open\b|\b(?:window|document|self|top|parent)\.location\b|\blocation\.(?:href|assign|replace)\b|\bwindow\.(?:top|parent)\b/;
const URL = /\bhttps?:\/\/|\bsrc\s*=\s*["']?\/\//i;
/** SVG's own namespace addresses look like web addresses but load nothing. */
const SVG_NAMESPACE = /https?:\/\/www\.w3\.org\/[\w/.#-]*/g;
const TAGS = /<\s*(script|link|iframe|frame|object|embed|form|meta|base)\b/i;
const OUTSIDE_IMAGE =
  /<\s*(img|image|source|video|audio)\b[^>]*\b(src|href)\s*=\s*["']?(?!data:|#)/i;
const SECRET_INPUT =
  /<input\b[^>]*\btype\s*=\s*["']?password|autocomplete\s*=\s*["']?(current-password|new-password|one-time-code|cc-)/i;
const HANDLER_ATTR = /\son[a-z]+\s*=\s*["']/i;
const MAX_PAGE = 150_000;

export function checkGadget(parts: GadgetParts, page: string): GadgetProblem[] {
  const problems: GadgetProblem[] = [];
  const markup = `${parts.html}\n${parts.css ?? ""}`;
  if (page.length > MAX_PAGE)
    problems.push({
      message: `The page is ${Math.round(page.length / 1000)} KB; keep it under 150 KB (shorter SVG, less repetition).`,
    });
  try {
    new Script(parts.js, { filename: "gadget.js" });
  } catch (error) {
    problems.push({
      message: `The script doesn't run: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}.`,
    });
  }
  if (NETWORK.test(parts.js))
    problems.push({
      message:
        "The script reaches for the network (fetch, sockets, import()); there is none here. Remove it.",
      safety: true,
    });
  if (STORAGE.test(parts.js))
    problems.push({
      message:
        "The script uses localStorage, sessionStorage, indexedDB or cookies, which throw here. Use G.save and G.load.",
    });
  if (EVAL.test(parts.js))
    problems.push({
      message:
        "The script uses eval, new Function or a string timer, which are blocked here. Write the code directly.",
      safety: true,
    });
  if (DIALOGS.test(parts.js))
    problems.push({
      message:
        "The script uses alert, confirm or prompt. Show it on the screen instead, or use G.listen for an answer.",
    });
  if (LEAVES.test(parts.js))
    problems.push({
      message:
        "The script tries to open or change the page's address, or reach the page around it. Gadgets stay on their own page.",
      safety: true,
    });
  if (URL.test(parts.js.replace(SVG_NAMESPACE, "")) || URL.test(markup.replace(SVG_NAMESPACE, "")))
    problems.push({
      message:
        "There's a web address in the gadget. Nothing can be loaded from outside: draw images with SVG or CSS and remove every http(s) address.",
      safety: true,
    });
  if (TAGS.test(parts.html) || OUTSIDE_IMAGE.test(parts.html))
    problems.push({
      message:
        "The markup has a script, link, iframe, form, meta, base or outside image tag. Remove it (the script goes in the <<<JS>>> part, images are inline SVG).",
      safety: true,
    });
  if (SECRET_INPUT.test(parts.html))
    problems.push({
      message: "The gadget has a password or card-number box. Gadgets never ask for those.",
      safety: true,
    });
  if (HANDLER_ATTR.test(parts.html))
    problems.push({
      message:
        "The markup has inline event handlers (onclick=…). Attach listeners in the script instead.",
    });
  if (
    !/<button\b/i.test(parts.html) &&
    !/addEventListener\s*\(\s*["'](pointer|click|touch)/.test(parts.js)
  )
    problems.push({
      message:
        "Nothing on the screen can be tapped. The gadget needs at least one real <button> (or a tap listener on the drawn thing).",
    });
  if (
    parts.uses.includes("motion") &&
    !/addEventListener\s*\(\s*["'](pointer|click|touch)|<button\b/i.test(`${parts.html}${parts.js}`)
  )
    problems.push({
      message:
        "It uses motion but has no tap way to do the same thing (a computer has no motion sensor).",
    });
  return problems;
}

/** What a browser saw when it opened the gadget and tapped its middle. */
export interface PlayMetrics {
  width: number;
  height: number;
  overflowX: number;
  errors?: string[];
  /** Visible elements on the first screen (0 means a blank page). */
  shown?: number;
  smallTargets?: string[];
  lowContrast?: string[];
}

export function playProblems(pages: PlayMetrics[]): GadgetProblem[] {
  const problems: GadgetProblem[] = [];
  for (const page of pages) {
    const at = `at ${page.width} px wide`;
    for (const error of (page.errors ?? []).slice(0, 4))
      problems.push({
        message: `When it was opened and tapped ${at}, the script failed: ${error.slice(0, 200)}`,
      });
    if (page.shown === 0) problems.push({ message: `The first screen is blank ${at}.` });
    if (page.overflowX > 4)
      problems.push({
        message: `It's ${Math.round(page.overflowX)} px wider than the screen ${at}; it must fit without sideways scrolling.`,
      });
    if (page.height > 980)
      problems.push({
        message: `The first screen is ${page.height} px tall ${at}; it should fit one phone screen (about 700 px) without scrolling.`,
      });
    if (page.smallTargets?.length)
      problems.push({
        message: `Some buttons are smaller than 44 px ${at}: ${page.smallTargets.slice(0, 3).join(", ")}.`,
      });
    if (page.lowContrast?.length)
      problems.push({
        message: `Some text is hard to read ${at}: ${page.lowContrast.slice(0, 3).join(", ")}.`,
      });
  }
  return problems;
}
