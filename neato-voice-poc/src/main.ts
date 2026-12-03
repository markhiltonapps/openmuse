// The page: starts the conversation on the chosen vendor (Nuance Labs or
// Tavus), shows the persona and the transcript, and runs the tools the persona
// calls. Both vendors share the transcript, the controls and the tools.

import {
  ActiveSessionError,
  ApiError,
  type Conversation,
  createNuanceConversation,
  JoinTimeoutError,
  MediaAccessError,
  PolicyCurfewError,
  type ToolOutput,
  WebRTCUnavailableError,
} from "@nuancelabs/js-sdk";
import { PERSONA_NAME } from "./persona";
import { TavusCall } from "./tavus-call";

const BOOKING_PAGE_URL =
  "https://agency.neatoventures.com/book/neato-demo-call-30-min";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const frame = $<HTMLDivElement>("frame");
const video = $<HTMLVideoElement>("avatar-video");
const audio = $<HTMLAudioElement>("avatar-audio");
const statusLine = $<HTMLParagraphElement>("status");
const speaking = $<HTMLSpanElement>("speaking");
const startButton = $<HTMLButtonElement>("start");
const muteButton = $<HTMLButtonElement>("mute");
const hangUpButton = $<HTMLButtonElement>("hang-up");
const transcript = $<HTMLOListElement>("transcript");
const booking = $<HTMLElement>("booking");
const bookingLink = $<HTMLAnchorElement>("booking-link");
const vendorPicker = $<HTMLFieldSetElement>("vendor");
const vendorLabel = $<HTMLSpanElement>("vendor-label");
bookingLink.href = BOOKING_PAGE_URL;

// --- Vendor --------------------------------------------------------------------

type Vendor = "nuance" | "tavus";
const VENDOR_NAMES: Record<Vendor, string> = { nuance: "Nuance Labs", tavus: "Tavus" };
const VENDOR_KEY = "neato-voice-vendor";

let vendor: Vendor = (() => {
  const asked = new URLSearchParams(location.search).get("vendor") ?? localStorage.getItem(VENDOR_KEY);
  return asked === "tavus" ? "tavus" : "nuance";
})();
showVendor();

vendorPicker.addEventListener("change", (event) => {
  const value = (event.target as HTMLInputElement).value;
  vendor = value === "tavus" ? "tavus" : "nuance";
  localStorage.setItem(VENDOR_KEY, vendor);
  showVendor();
});

function showVendor() {
  for (const input of vendorPicker.querySelectorAll<HTMLInputElement>("input")) {
    input.checked = input.value === vendor;
  }
  vendorLabel.textContent = VENDOR_NAMES[vendor];
}

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const visitorId = (() => {
  const key = "neato-voice-visitor";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
})();

// --- The conversation --------------------------------------------------------

const conversation: Conversation = createNuanceConversation({
  token: async () => {
    const response = await fetch("/api/nuance-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visitorId, timezone }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      token?: string;
      error?: string;
    };
    if (!response.ok || !data.token) {
      throw new Error(data.error ?? `Token request failed (${response.status}).`);
    }
    return data.token;
  },
  // A sales chat is voice only on the visitor's side.
  mediaDevices: { cameraEnabled: false },
  maxSessionSeconds: 10 * 60,
});

conversation.onChange((event) => {
  switch (event.type) {
    case "state-changed":
      frame.dataset.state = event.state;
      if (event.state === "connecting") setStatus("Connecting…");
      if (event.state === "queued") setStatus("Busy right now. Trying again…");
      setLive(event.state === "connecting" || event.state === "queued" || event.state === "connected");
      break;
    case "avatar-preparing":
      setStatus(`${PERSONA_NAME} is getting ready. This can take up to half a minute.`);
      break;
    case "join-slow":
      setStatus("Still connecting. A VPN or a privacy extension can block calls.");
      break;
    case "tracks-changed":
      conversation.avatar.videoTrack?.attach(video);
      conversation.avatar.audioTrack?.attach(audio);
      break;
    case "avatar-presented":
      frame.dataset.state = "presented";
      void conversation.sendInterfaceEvent({
        type: "response.create",
        response: {
          instructions:
            "Greet the visitor warmly in one or two short sentences, say you're with Neato Ventures, and ask what kind of business they run.",
        },
      });
      break;
    case "speaking-changed":
      if (event.participant === "avatar") speaking.hidden = !event.isSpeaking;
      break;
    case "session-ended":
      addLine("system", event.message ?? endMessage(event.endReason ?? event.reason));
      setStatus("Call ended. Start again any time.");
      break;
  }
});

// --- Transcript ---------------------------------------------------------------

let personaLine: HTMLLIElement | null = null;
const userTurns = new Map<string, HTMLLIElement>();

conversation.onInterfaceEvent((event) => {
  switch (event.type) {
    case "session.output_transcript.delta": {
      personaLine ??= addLine("persona", "");
      personaLine.querySelector("span")!.textContent += String(event.delta ?? "");
      scrollLog();
      break;
    }
    case "session.output_audio.done":
      personaLine = null;
      break;
    case "session.input_transcript.done": {
      const text = String(event.transcript ?? "").trim();
      const replaced = typeof event.replaces_event_id === "string" ? userTurns.get(event.replaces_event_id) : undefined;
      if (replaced) {
        replaced.querySelector("span")!.textContent = text;
        userTurns.set(String(event.event_id), replaced);
      } else if (text) {
        // The settled user turn arrives as the reply opens: put it above that reply.
        const line = makeLine("you", text);
        if (personaLine) transcript.insertBefore(line, personaLine);
        else transcript.append(line);
        userTurns.set(String(event.event_id), line);
        personaLine = null;
      }
      scrollLog();
      break;
    }
    case "error":
      console.warn("Nuance Live error", event);
      break;
  }
});

function makeLine(who: "you" | "persona" | "system", text: string): HTMLLIElement {
  const li = document.createElement("li");
  li.className = who;
  const label = document.createElement("b");
  label.textContent = who === "you" ? "You" : who === "persona" ? PERSONA_NAME : "";
  const body = document.createElement("span");
  body.textContent = text;
  li.append(label, body);
  return li;
}

function addLine(who: "you" | "persona" | "system", text: string): HTMLLIElement {
  const li = makeLine(who, text);
  transcript.append(li);
  scrollLog();
  return li;
}

function scrollLog() {
  transcript.lastElementChild?.scrollIntoView({ block: "nearest" });
}

// --- Tools ------------------------------------------------------------------------

conversation.onToolCall(async (call) => {
  const output = await runTool(call.name, call.arguments ?? {});
  await conversation.sendToolResult(call.callId, output as ToolOutput);
});

/** Runs a tool for either vendor. Results stay small: Tavus caps messages at 4 KB. */
async function runTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    switch (name) {
      case "get_available_times": {
        if (typeof args.date !== "string") return fail("Which day? I need a date.");
        const query = new URLSearchParams({ date: args.date, timezone });
        return await api(`/api/availability?${query}`);
      }
      case "book_discovery_call": {
        const { start, name, email } = args;
        if (typeof start !== "string" || typeof name !== "string" || typeof email !== "string") {
          return fail("I need the chosen time, a name and an email address.");
        }
        const result = await api("/api/book", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ start, name, email, timezone }),
        });
        if ("booked" in result) addLine("system", `Discovery call booked for ${String(result.when)}.`);
        return result;
      }
      case "show_booking_link":
        booking.hidden = false;
        booking.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return { shown: true, note: "The booking page link is now on the visitor's screen." };
      default:
        return fail(`I can't run ${name}.`);
    }
  } catch {
    return fail(`${name} didn't answer.`);
  }
}

async function api(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(path, init);
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) return fail(typeof data.error === "string" ? data.error : "That didn't work.");
  return data;
}

function fail(message: string): { error: { message: string } } {
  return { error: { message } };
}

// --- Tavus -------------------------------------------------------------------------

const tavus = new TavusCall({
  video,
  audio,
  onStatus: setStatus,
  onPresented: () => {
    frame.dataset.state = "presented";
  },
  onSpeaking: (on) => {
    speaking.hidden = !on;
  },
  onLine: (who, text) => {
    addLine(who, text);
  },
  onTool: runTool,
  onEnded: (message) => {
    addLine("system", message);
    frame.dataset.state = "disconnected";
    setLive(false);
    setStatus("Call ended. Start again any time.");
  },
});

window.addEventListener("pagehide", () => tavus.endOnUnload());

// --- Controls -------------------------------------------------------------------

startButton.addEventListener("click", async () => {
  transcript.replaceChildren();
  booking.hidden = true;
  muted = false;
  muteButton.textContent = "Mute mic";
  addLine("system", `Calling ${PERSONA_NAME} on ${VENDOR_NAMES[vendor]}.`);
  try {
    if (vendor === "tavus") {
      setLive(true);
      frame.dataset.state = "connecting";
      await tavus.start({ visitorId, timezone });
    } else {
      await conversation.connect();
    }
  } catch (error) {
    console.error(error, vendor === "nuance" ? conversation.lastJoin : undefined);
    setLive(false);
    frame.dataset.state = "failed";
    setStatus(startError(error));
  }
});

hangUpButton.addEventListener("click", () => {
  if (tavus.live) void tavus.stop();
  else void conversation.disconnect();
});

let muted = false;
muteButton.addEventListener("click", async () => {
  muted = !muted;
  if (tavus.live) await tavus.setMuted(muted);
  else if (muted) await conversation.user.muteAudio();
  else await conversation.user.unmuteAudio();
  muteButton.textContent = muted ? "Unmute mic" : "Mute mic";
});

function setLive(live: boolean) {
  startButton.hidden = live;
  muteButton.hidden = !live;
  hangUpButton.hidden = !live;
  vendorPicker.disabled = live;
}

function setStatus(text: string) {
  statusLine.textContent = text;
}

function startError(error: unknown): string {
  if (error instanceof MediaAccessError) {
    return error.reason === "permission-denied"
      ? "Microphone access was blocked. Allow it in your browser and try again."
      : "Your microphone couldn't be opened. Check it's connected and not in use.";
  }
  if (error instanceof ActiveSessionError) return "All lines are busy right now. Try again in a few minutes.";
  if (error instanceof PolicyCurfewError) return "New calls are paused for now. Try again later.";
  if (error instanceof WebRTCUnavailableError) return "This browser has calling turned off. Try another browser.";
  if (error instanceof JoinTimeoutError) return "The call couldn't connect. A VPN or privacy extension may be blocking it.";
  if (error instanceof ApiError) {
    if (error.status === 429) return "We've hit today's call limit. Try again tomorrow.";
    if (error.status === 403 && error.code === "legal_blocked") return "This demo isn't available in your region.";
    return `The call service said no (${error.status}${error.code ? `, ${error.code}` : ""}). Try again shortly.`;
  }
  return error instanceof Error ? error.message : "Something went wrong starting the call.";
}

function endMessage(reason: string): string {
  switch (reason) {
    case "end_call":
      return `${PERSONA_NAME} ended the call.`;
    case "time-limit":
    case "expired":
      return "The call reached its time limit.";
    case "connection-lost":
    case "connection_lost":
      return "The connection dropped.";
    case "refused":
      return "The call couldn't start.";
    default:
      return "Call ended.";
  }
}
