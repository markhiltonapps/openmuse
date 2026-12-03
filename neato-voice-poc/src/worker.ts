// Cloudflare Worker: serves the page and holds the secrets.
//
//   POST /api/nuance-token   mints a single-use Nuance Live session token
//   POST /api/tavus-conversation  starts a Tavus CVI conversation (private room)
//   POST /api/tavus-end      ends that Tavus conversation
//   GET  /api/availability   open discovery-call times from Votel (api mode)
//   POST /api/book           books a discovery call in Votel (api mode)
//
// Everything else is the static page in ./dist.

import {
  type BookingMode,
  SYSTEM_PROMPT,
  backendInstructions,
  toolsFor,
} from "./persona";
import { TavusError, type TavusEnv, endConversation, startConversation } from "./tavus-api";

interface Env extends TavusEnv {
  ASSETS: Fetcher;
  /** Secret: the nk_… key from platform.nuancelabs.ai. */
  NUANCE_API_KEY?: string;
  NUANCE_API_URL?: string;
  /** Optional: overrides the persona's face and voice (mira, sam or sonia). */
  NUANCE_PERSONA_ID?: string;
  /** Secret, optional: a Votel sk_… key. Without it the rep shows the booking page instead. */
  VOTEL_API_KEY?: string;
  VOTEL_BASE_URL?: string;
  VOTEL_BOOKING_CONFIG_ID?: string;
  BOOKING_PAGE_URL?: string;
}

const DEFAULT_NUANCE_API = "https://api.nuancelabs.ai";
const DEFAULT_VOTEL_BASE = "https://agency.neatoventures.com";
const DISCOVERY_CALL_MINUTES = 30;
const DEFAULT_PERSONA_ID = "mira";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    // Only this site's own page may call the API.
    if (!isSameOrigin(request, url)) return json({ error: "forbidden" }, 403);

    try {
      if (url.pathname === "/api/nuance-token" && request.method === "POST") {
        if (!allow(request, "token", 20)) return tooMany();
        return await mintToken(request, env);
      }
      if (url.pathname === "/api/tavus-conversation" && request.method === "POST") {
        if (!allow(request, "token", 20)) return tooMany();
        return await tavusConversation(request, env);
      }
      if (url.pathname === "/api/tavus-end" && request.method === "POST") {
        return await tavusEnd(request, env);
      }
      if (url.pathname === "/api/availability" && request.method === "GET") {
        if (!allow(request, "votel", 60)) return tooMany();
        return await availability(url, env);
      }
      if (url.pathname === "/api/book" && request.method === "POST") {
        if (!allow(request, "book", 5)) return tooMany();
        return await book(request, env);
      }
      return json({ error: "not_found" }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: "server_error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

// --- Nuance --------------------------------------------------------------

async function mintToken(request: Request, env: Env): Promise<Response> {
  if (!env.NUANCE_API_KEY) {
    return json({ error: "NUANCE_API_KEY is not set on the server." }, 503);
  }
  const { visitorId, timezone } = await visitor(request);
  const mode = bookingMode(env);

  const response = await fetch(
    `${env.NUANCE_API_URL ?? DEFAULT_NUANCE_API}/session-tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.NUANCE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        interface: "nuance_live",
        personality: {
          // The face and voice: "mira" (photorealistic), "sam" (illustrated) or "sonia" (3D-animated).
          persona_id: env.NUANCE_PERSONA_ID ?? DEFAULT_PERSONA_ID,
          system_prompt: SYSTEM_PROMPT,
        },
        interface_setup: {
          delegation: {
            type: "responses",
            responses: {
              model: "default",
              instructions: backendInstructions(mode, todayLabel(timezone)),
              tools: toolsFor(mode),
              reasoning: { effort: "low" },
            },
          },
          runtime_tools: { end_call: true },
          // A sales chat doesn't need the visitor's camera.
          video: { input: { camera: false } },
        },
        end_user_id: `visitor:${visitorId}`,
      }),
    },
  );

  const text = await response.text();
  if (!response.ok) {
    console.error("session-tokens refused", response.status, text);
    const refusal = safeJson(text) as { detail?: unknown; code?: unknown } | string;
    if (response.status === 429 && typeof refusal === "object" && refusal.code === "credits_spent") {
      return json({ error: "Nuance's credits for today are used up. They renew at midnight UTC." }, 429);
    }
    return json({ error: `Nuance refused the token (${response.status}).`, detail: safeJson(text) }, 502);
  }
  const minted = JSON.parse(text) as { token: string; warnings?: unknown[] };
  if (minted.warnings?.length) console.warn("session-tokens warnings", minted.warnings);
  return json({ token: minted.token, bookingMode: mode });
}

// --- Tavus ------------------------------------------------------------------------

async function tavusConversation(request: Request, env: Env): Promise<Response> {
  if (!env.TAVUS_API_KEY) {
    return json({ error: "TAVUS_API_KEY is not set on the server." }, 503);
  }
  const { visitorId, timezone } = await visitor(request);
  const mode = bookingMode(env);
  try {
    const started = await startConversation(env, {
      mode,
      today: todayLabel(timezone),
      visitorId,
    });
    return json({ ...started, bookingMode: mode });
  } catch (error) {
    if (error instanceof TavusError) {
      return json({ error: error.message, detail: error.detail }, error.status === 429 ? 429 : 502);
    }
    throw error;
  }
}

async function tavusEnd(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { conversationId?: unknown };
  const id = typeof body.conversationId === "string" ? body.conversationId : "";
  if (!env.TAVUS_API_KEY || !/^c[0-9a-z]{4,40}$/i.test(id)) return json({ ended: false }, 400);
  try {
    await endConversation(env, id);
  } catch (error) {
    if (!(error instanceof TavusError)) throw error;
    // Already ended, or not ours: nothing more to do.
  }
  return json({ ended: true });
}

/** The visitor's id and time zone from the page's request body. */
async function visitor(request: Request): Promise<{ visitorId: string; timezone: string }> {
  const body = (await request.json().catch(() => ({}))) as {
    visitorId?: unknown;
    timezone?: unknown;
  };
  const visitorId =
    typeof body.visitorId === "string" && /^[A-Za-z0-9_.:-]{8,64}$/.test(body.visitorId)
      ? body.visitorId
      : crypto.randomUUID();
  return { visitorId, timezone: validTimezone(body.timezone) ?? "America/Chicago" };
}

// --- Votel booking ---------------------------------------------------------

function bookingMode(env: Env): BookingMode {
  return env.VOTEL_API_KEY ? "api" : "link";
}

async function availability(url: URL, env: Env): Promise<Response> {
  if (!env.VOTEL_API_KEY) return json({ error: "booking_not_configured" }, 503);
  const date = url.searchParams.get("date") ?? "";
  const timezone = validTimezone(url.searchParams.get("timezone")) ?? "America/Chicago";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "date must be YYYY-MM-DD" }, 400);

  const slots = await fetchSlots(env, date, timezone);
  if (slots instanceof Response) return slots;
  return json({
    date,
    timezone,
    // A handful is plenty to say aloud.
    slots: spread(slots, 8).map((s) => ({ start: s.start, label: label(s.start, timezone) })),
  });
}

async function book(request: Request, env: Env): Promise<Response> {
  if (!env.VOTEL_API_KEY) return json({ error: "booking_not_configured" }, 503);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const timezone = validTimezone(body.timezone) ?? "America/Chicago";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const start = typeof body.start === "string" ? body.start : "";
  if (!name) return json({ error: "A name is needed." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "That email address doesn't look complete." }, 400);
  const startMs = Date.parse(start);
  if (Number.isNaN(startMs)) return json({ error: "Pick a time from the available times first." }, 400);

  // Re-check the slot server-side instead of trusting the page.
  const day = ymd(startMs, timezone);
  const slots = await fetchSlots(env, day, timezone);
  if (slots instanceof Response) return slots;
  const slot = slots.find((s) => s.startMs === startMs);
  if (!slot) return json({ error: "That time isn't open any more. Pick another." }, 409);

  const response = await votel(env, "/api/scheduling/bookings", {
    method: "POST",
    body: JSON.stringify({
      booking_config_id: configId(env),
      starts_at: new Date(slot.startMs).toISOString(),
      ends_at: new Date(slot.endMs).toISOString(),
      duration_minutes: DISCOVERY_CALL_MINUTES,
      timezone,
      client_timezone: timezone,
      client_name: name,
      client_email: email,
      save_contact: true,
      ...(slot.staffUserId ? { staff_user_id: slot.staffUserId } : {}),
      internal_notes: "Booked by the Neato voice sales rep POC.",
      metadata: { source: "neato-voice-poc" },
    }),
  });
  if (!response.ok) {
    console.error("votel booking refused", response.status, await response.text());
    return json({ error: "The calendar didn't accept the booking." }, 502);
  }
  return json({ booked: true, when: label(new Date(slot.startMs).toISOString(), timezone) });
}

interface Slot {
  start: string;
  startMs: number;
  endMs: number;
  staffUserId?: string;
}

async function fetchSlots(env: Env, date: string, timezone: string): Promise<Slot[] | Response> {
  const query = new URLSearchParams({ config_id: configId(env), date, timezone });
  const response = await votel(env, `/api/scheduling/bookings/availability?${query}`);
  if (!response.ok) {
    console.error("votel availability refused", response.status, await response.text());
    return json({ error: "The calendar couldn't be checked right now." }, 502);
  }
  const data = (await response.json()) as {
    timezone?: string;
    slots?: { start: string; end: string; staff_user_id?: string }[];
  };
  const zone = data.timezone ?? timezone;
  const now = Date.now();
  return (data.slots ?? [])
    .map((s) => {
      const startMs = toInstant(s.start, zone);
      const endMs = toInstant(s.end, zone);
      return {
        start: new Date(startMs).toISOString(),
        startMs,
        endMs,
        staffUserId: s.staff_user_id,
      };
    })
    .filter((s) => !Number.isNaN(s.startMs) && s.startMs > now);
}

function votel(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${env.VOTEL_BASE_URL ?? DEFAULT_VOTEL_BASE}${path}`, {
    ...init,
    headers: {
      "X-API-Key": env.VOTEL_API_KEY ?? "",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });
}

function configId(env: Env): string {
  return env.VOTEL_BOOKING_CONFIG_ID ?? "68fc7813-adcb-4142-b44a-09a187f79f44";
}

// --- Time helpers ------------------------------------------------------------

/** Parses an ISO time; one without an offset is read as wall time in `zone`. */
function toInstant(value: string, zone: string): number {
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(value)) return Date.parse(value);
  const asUtc = Date.parse(`${value}Z`);
  if (Number.isNaN(asUtc)) return Number.NaN;
  return asUtc - zoneOffsetMs(asUtc, zone);
}

function zoneOffsetMs(utcMs: number, zone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall - utcMs;
}

function ymd(ms: number, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(ms));
}

function label(iso: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
}

function todayLabel(zone: string): string {
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date());
  return `${date} (${ymd(Date.now(), zone)}), in the visitor's time zone, ${zone}`;
}

function validTimezone(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return undefined;
  }
}

/** Up to `n` items spread across the list, so the times cover the whole day. */
function spread<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  const step = items.length / n;
  return Array.from({ length: n }, (_, i) => items[Math.floor(i * step)]);
}

// --- Guards ------------------------------------------------------------------

function isSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  if (origin) return origin === url.origin;
  // Browsers send Origin on POST; a GET from our page sends a same-origin Referer.
  const referer = request.headers.get("Referer");
  return referer ? new URL(referer).origin === url.origin : false;
}

// Best effort, per Worker instance: enough to slow casual abuse of a POC.
// For anything public and long-lived, put Cloudflare rate limiting or Turnstile in front.
const hits = new Map<string, number[]>();
function allow(request: Request, bucket: string, perHour: number): boolean {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= perHour) return false;
  recent.push(now);
  hits.set(key, recent);
  return true;
}

function tooMany(): Response {
  return json({ error: "Too many requests. Try again later." }, 429);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}
