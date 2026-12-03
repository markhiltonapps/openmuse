// Tavus CVI, server side: keeps TAVUS_API_KEY in the Worker.
//
// The first call after a deploy sets Tavus up from persona.ts: it creates (or
// updates) the booking tools and creates a PAL with Mira's prompt, then reuses
// that PAL. The PAL's name carries a hash of its settings, so editing
// persona.ts makes a fresh PAL on the next call instead of changing a live one.

import {
  type BookingMode,
  PERSONA_NAME,
  TAVUS_GREETING,
  type TavusTool,
  tavusSystemPrompt,
  tavusToolsFor,
} from "./persona";

export interface TavusEnv {
  /** Secret: the API key from platform.tavus.io (PAL Maker → API keys). */
  TAVUS_API_KEY?: string;
  /**
   * Optional: use a PAL you manage in Tavus's PAL Maker (its face, voice and
   * prompt) instead of the generated one. The booking tools are attached to it
   * automatically.
   */
  TAVUS_PAL_ID?: string;
  /** Optional: a different stock or custom face for the generated PAL. */
  TAVUS_FACE_ID?: string;
  /** Optional: a Tavus voice (v…) for the generated PAL. */
  TAVUS_VOICE_ID?: string;
  /** Optional: the PAL's LLM, such as tavus-gpt-sol. Unset uses Tavus's default. */
  TAVUS_LLM_MODEL?: string;
}

const TAVUS_API = "https://tavusapi.com";
// "Joyce", one of Tavus's featured stock faces.
const DEFAULT_FACE_ID = "r4b03c679d42";
const MAX_CALL_SECONDS = 10 * 60;

export class TavusError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export interface StartedConversation {
  conversationId: string;
  conversationUrl: string;
  meetingToken?: string;
}

export async function startConversation(
  env: TavusEnv,
  options: { mode: BookingMode; today: string; visitorId: string },
): Promise<StartedConversation> {
  const palId = env.TAVUS_PAL_ID
    ? await yourPal(env, env.TAVUS_PAL_ID.trim(), options.mode)
    : await generatedPal(env, options.mode);
  const created = (await tavus(env, "/v2/conversations", {
    method: "POST",
    body: {
      pal_id: palId,
      conversation_name: `Neato website visitor ${options.visitorId.slice(0, 8)}`,
      // The PAL's prompt is fixed; the date changes daily, so it goes here.
      conversational_context: `Today is ${options.today}.`,
      // A private room: only the holder of the meeting token can join.
      require_auth: true,
      max_participants: 2,
      properties: {
        max_call_duration: MAX_CALL_SECONDS,
        // Stop billing soon after the visitor leaves or if they never join.
        participant_left_timeout: 10,
        participant_absent_timeout: 90,
      },
    },
  })) as { conversation_id: string; conversation_url: string; meeting_token?: string };
  return {
    conversationId: created.conversation_id,
    conversationUrl: created.conversation_url,
    meetingToken: created.meeting_token,
  };
}

export async function endConversation(env: TavusEnv, conversationId: string): Promise<void> {
  await tavus(env, `/v2/conversations/${encodeURIComponent(conversationId)}/end`, {
    method: "POST",
  });
}

// --- PAL setup ----------------------------------------------------------------

// Per Worker instance: PALs from TAVUS_PAL_ID whose tools are already attached.
const readyPals = new Map<string, Promise<string>>();

/** A PAL you manage in Tavus: attach any booking tools it's missing, then use it. */
function yourPal(env: TavusEnv, palId: string, mode: BookingMode): Promise<string> {
  const key = `${palId}:${mode}`;
  let pending = readyPals.get(key);
  if (!pending) {
    pending = attachMissingTools(env, palId, mode)
      .then(() => palId)
      .catch((error) => {
        readyPals.delete(key);
        throw error;
      });
    readyPals.set(key, pending);
  }
  return pending;
}

async function attachMissingTools(env: TavusEnv, palId: string, mode: BookingMode): Promise<void> {
  const attached = (await tavus(env, `/v2/pals/${encodeURIComponent(palId)}/tools`)) as {
    data?: { name: string }[];
  };
  const names = new Set((attached.data ?? []).map((t) => t.name));
  const missing = tavusToolsFor(mode).filter((tool) => !names.has(tool.name));
  if (!missing.length) return;
  const toolIds = await Promise.all(missing.map((tool) => upsertTool(env, tool)));
  await tavus(env, `/v2/pals/${encodeURIComponent(palId)}/tools`, {
    method: "POST",
    body: { tool_ids: toolIds },
  });
}

// Per Worker instance, so concurrent first calls share one setup.
const pals = new Map<string, Promise<string>>();

/** How the PAL listens, thinks and takes turns. Tuned for a lively sales chat. */
function palLayers(env: TavusEnv): Record<string, unknown> {
  return {
    llm: {
      ...(env.TAVUS_LLM_MODEL ? { model: env.TAVUS_LLM_MODEL } : {}),
      // A little more variety in wording than the default.
      extra_body: { temperature: 0.8 },
    },
    ...(env.TAVUS_VOICE_ID ? { tts: { voice_id: env.TAVUS_VOICE_ID } } : {}),
    // Perception stays on (Tavus's default, Raven): even with the camera off it
    // hears the visitor's tone, and the face's expressions follow it.
    conversational_flow: {
      turn_detection_model: "sparrow-2",
      // Answer quickly instead of waiting out every pause.
      turn_taking_patience: "low",
      // Speak up after a short silence, as Tavus suggests for sales.
      idle_engagement: "eager",
    },
  };
}

function generatedPal(env: TavusEnv, mode: BookingMode): Promise<string> {
  const faceId = env.TAVUS_FACE_ID ?? DEFAULT_FACE_ID;
  const settings = {
    prompt: tavusSystemPrompt(mode),
    greeting: TAVUS_GREETING,
    tools: tavusToolsFor(mode),
    faceId,
    layers: palLayers(env),
  };
  const key = JSON.stringify(settings);
  let pending = pals.get(key);
  if (!pending) {
    pending = findOrCreatePal(env, mode, settings).catch((error) => {
      pals.delete(key);
      throw error;
    });
    pals.set(key, pending);
  }
  return pending;
}

async function findOrCreatePal(
  env: TavusEnv,
  mode: BookingMode,
  settings: {
    prompt: string;
    greeting: string;
    tools: TavusTool[];
    faceId: string;
    layers: Record<string, unknown>;
  },
): Promise<string> {
  // Letters, digits and spaces only: Tavus drops other characters from names,
  // and a changed name would no longer match on the next lookup.
  const palName = `Neato ${PERSONA_NAME} POC ${mode} ${(await sha256(JSON.stringify(settings))).slice(0, 10)}`;

  for (let page = 1; page <= 10; page++) {
    const list = (await tavus(env, `/v2/pals?pal_type=user&limit=100&page=${page}`)) as {
      data?: { pal_id: string; pal_name: string }[];
    };
    const found = list.data?.find((p) => sameName(p.pal_name, palName));
    if (found) return found.pal_id;
    if (!list.data || list.data.length < 100) break;
  }

  const toolIds = await Promise.all(settings.tools.map((tool) => upsertTool(env, tool)));
  const created = (await tavus(env, "/v2/pals", {
    method: "POST",
    body: {
      pal_name: palName,
      system_prompt: settings.prompt,
      greeting: settings.greeting,
      default_face_id: settings.faceId,
      pipeline_mode: "full",
      layers: settings.layers,
    },
  })) as { pal_id: string };

  if (toolIds.length) {
    await tavus(env, `/v2/pals/${created.pal_id}/tools`, {
      method: "POST",
      body: { tool_ids: toolIds },
    });
  }
  return created.pal_id;
}

/** Creates the tool, or brings an existing tool of the same name up to date. */
async function upsertTool(env: TavusEnv, tool: TavusTool): Promise<string> {
  const query = new URLSearchParams({ type: "user", limit: "100", name_or_uuid: tool.name });
  const list = (await tavus(env, `/v2/tools?${query}`)) as {
    data?: { tool_id: string; name: string }[];
  };
  const existing = list.data?.find((t) => t.name === tool.name);
  if (existing) {
    await tavus(env, `/v2/tools/${existing.tool_id}`, { method: "PATCH", body: tool });
    return existing.tool_id;
  }
  const created = (await tavus(env, "/v2/tools", { method: "POST", body: tool })) as {
    tool_id: string;
  };
  return created.tool_id;
}

// --- HTTP ------------------------------------------------------------------------

async function tavus(
  env: TavusEnv,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await fetch(`${TAVUS_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "x-api-key": env.TAVUS_API_KEY ?? "",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  if (!response.ok) {
    console.error("tavus refused", init.method ?? "GET", path, response.status, text.slice(0, 1000));
    throw new TavusError(`Tavus refused ${init.method ?? "GET"} ${path.split("?")[0]} (${response.status}).`, response.status, parse(text));
  }
  return text ? parse(text) : {};
}

/** Compares names the way Tavus stores them: letters and digits only, any case. */
function sameName(a: string | undefined, b: string): boolean {
  const simple = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return a !== undefined && simple(a) === simple(b);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
