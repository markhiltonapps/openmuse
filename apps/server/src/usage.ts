import type { Store } from "./db.ts";

/** Tokens from one model call, split the way providers bill them. */
export interface Tokens {
  /** Input read at the full price. */
  input: number;
  /** Input read from the prompt cache, at a tenth of the price. */
  cacheRead: number;
  /** Input written to the prompt cache (Claude charges a quarter more for it). */
  cacheWrite: number;
  output: number;
  /** Web searches the model ran itself, billed per search. */
  searches: number;
}
/** Called after each model call with the model it used and what it read and wrote. */
export type UsageSink = (model: string, tokens: Tokens) => void;
/** What the usage is for, as shown to the person. */
export type UsageKind =
  | "chat"
  | "background"
  | "search"
  | "feed"
  | "pictures"
  | "import"
  | "avatar"
  | "ideas"
  | "summary"
  | "code"
  | "recipes"
  | "receipts"
  | "voice"
  /** Meetings recorded in the app, transcribed by the minute. */
  | "meetings"
  /** The coaching after a rehearsed conversation. */
  | "rehearsal"
  /** Neddy's once-a-day look for anything worth mentioning (proactive.ts). */
  | "daily-check"
  /** Walking and driving directions written from map data (directions.ts). */
  | "directions"
  /** Gadgets made and changed on the strong model (gadgets/gadgets.ts). */
  | "gadgets";

/** Dollars per million tokens. */
export interface Price {
  input: number;
  output: number;
  /** Input read from the cache, when it isn't a tenth of `input`. */
  cacheRead?: number;
}
/**
 * List prices in US dollars per million tokens, matched on the start of the model name.
 * MODEL_PRICES adds or corrects models: "claude-opus-5=5/25,gpt-5.6-terra=2/12".
 */
export const PRICES: Record<string, Price> = {
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-opus-4-5": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "gpt-5.6-terra": { input: 2, output: 12 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2 },
  "gemini-3.1-pro": { input: 2, output: 12 },
  "gemini-3.7-flash": { input: 0.75, output: 3.75 },
  // On OpenRouter (openrouter.ai/api/v1/models, 2026-10-06).
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "deepseek-v4.1-flash": { input: 0.0395, output: 1.2, cacheRead: 0.015 },
};
/** Anthropic's server-side web search: $10 per 1,000 searches. */
const SEARCH_PRICE = 0.01;
/**
 * Live voice, in dollars per minute of session time (silence counts), matched like PRICES.
 * VOICE_PRICES adds or corrects them: "gpt-live-1=0.05".
 */
export const MINUTE_PRICES: Record<string, number> = {
  "gpt-live-1": 0.05,
  // Our own voice (Pipecat): connected minutes are what Soniox bills for listening; the relay
  // (Cloudflare TURN) and the voice service's CPU add a fraction of a cent an hour.
  "pipecat-voice": 0.002,
  // Recorded meetings, transcribed by Soniox: $0.10 an hour of audio (soniox.com/pricing).
  "soniox-stt-async": 0.1 / 60,
};
export function parseMinutePrices(value = process.env.VOICE_PRICES ?? "") {
  const prices: Record<string, number> = {};
  for (const pair of value.split(",")) {
    const [model, rate] = pair.split("=").map((part) => part.trim());
    if (model && Number.isFinite(Number(rate))) prices[modelName(model)] = Number(rate);
  }
  return prices;
}
/**
 * Text-to-speech, in dollars per million characters spoken, matched like PRICES.
 * VOICE_CHARACTER_PRICES adds or corrects them: "inworld-tts-2-flash=15".
 */
export const CHARACTER_PRICES: Record<string, number> = {
  "inworld-tts-2-flash": 15,
  "inworld-tts-2": 25,
  "simba-3.2": 6.58,
};
export function parseCharacterPrices(value = process.env.VOICE_CHARACTER_PRICES ?? "") {
  return parseMinutePrices(value);
}

export function parsePrices(value = process.env.MODEL_PRICES ?? ""): Record<string, Price> {
  const prices: Record<string, Price> = {};
  for (const pair of value.split(",")) {
    const [model, rates] = pair.split("=").map((part) => part.trim());
    const [input, output] = (rates ?? "").split("/").map(Number);
    if (model && Number.isFinite(input) && Number.isFinite(output))
      prices[modelName(model)] = { input: input as number, output: output as number };
  }
  return prices;
}

/** "anthropic/claude-sonnet-5" → "claude-sonnet-5"; "openrouter/openai/gpt-6.1-sol" → "gpt-6.1-sol". */
export function modelName(model: string) {
  return model
    .trim()
    .replace(/^openrouter[/:]/i, "")
    .replace(/^[^/:]*[/:]/, "")
    .toLowerCase();
}
const provider = (model: string) =>
  /^claude/.test(model) ? "anthropic" : /^gemini/.test(model) ? "google" : "openai";

export function priceOf(model: string, prices: Record<string, Price>) {
  const name = modelName(model);
  const keys = Object.keys(prices).sort((a, b) => b.length - a.length);
  // "claude-haiku-4.5" is also written "claude-haiku-4-5".
  const key =
    keys.find((k) => name.startsWith(k)) ??
    keys.find((k) => name.replace(/\./g, "-").startsWith(k));
  return key ? prices[key] : undefined;
}

/** Estimated cost in dollars, or undefined for a model without a known price. */
export function costOf(model: string, tokens: Tokens, prices: Record<string, Price>) {
  const price = priceOf(model, prices);
  if (!price) return tokens.searches ? tokens.searches * SEARCH_PRICE : undefined;
  const write = provider(modelName(model)) === "anthropic" ? 1.25 : 1;
  return (
    (tokens.input * price.input +
      tokens.cacheRead * (price.cacheRead ?? price.input * 0.1) +
      tokens.cacheWrite * price.input * write +
      tokens.output * price.output) /
      1_000_000 +
    tokens.searches * SEARCH_PRICE
  );
}

/** A Claude Messages API `usage` object. */
export interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number } | null;
}
export function fromAnthropic(usage: AnthropicUsage | undefined): Tokens | undefined {
  if (!usage) return undefined;
  return {
    input: usage.input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    searches: usage.server_tool_use?.web_search_requests ?? 0,
  };
}
/** TanStack AI usage, whose prompt tokens include cache reads except for Claude. */
export function fromTanstack(
  model: string,
  usage: {
    promptTokens: number;
    completionTokens: number;
    promptTokensDetails?: { cachedTokens?: number; cacheWriteTokens?: number };
    providerUsageDetails?: unknown;
  },
): Tokens {
  const cacheRead = usage.promptTokensDetails?.cachedTokens ?? 0;
  const cacheWrite = usage.promptTokensDetails?.cacheWriteTokens ?? 0;
  // Claude counts cache reads apart from prompt tokens; OpenAI-style usage (OpenRouter too)
  // includes them.
  const claude =
    !/^openrouter[/:]/i.test(model.trim()) && provider(modelName(model)) === "anthropic";
  const details = usage.providerUsageDetails as
    | { serverToolUse?: { webSearchRequests?: number } }
    | undefined;
  return {
    input: claude ? usage.promptTokens : Math.max(0, usage.promptTokens - cacheRead),
    cacheRead,
    cacheWrite,
    output: usage.completionTokens,
    searches: details?.serverToolUse?.webSearchRequests ?? 0,
  };
}

interface UsageLine extends Tokens {
  kind: UsageKind;
  model: string;
  calls: number;
  /** Seconds of live voice; each call is one conversation. */
  seconds?: number;
  /** Characters spoken by a text-to-speech voice. */
  characters?: number;
  /** Dollars the provider reported itself (pictures are priced per picture, not per token). */
  dollars?: number;
}
interface UsageMonth {
  /** The month in UTC, "2026-09". */
  id: string;
  lines: UsageLine[];
  updatedAt: string;
}
/** One day's usage, in the person's own time zone: "2026-10-06". */
type UsageDay = UsageMonth;
/** Totals for a stretch of time. */
export interface UsageTotals {
  cost: number;
  calls: number;
  /** Tokens read and written. */
  tokens: number;
}
const DAY = 86_400_000;
/** The person's calendar day, never UTC's. */
const localDay = (at: Date, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" }).format(at);
  }
};
const TOKEN_KEYS = ["input", "cacheRead", "cacheWrite", "output", "searches"] as const;

/**
 * Model usage per person per month, kept to see what each person costs and, later, to set plan
 * limits. Costs are estimates from list prices; the provider's bill is the final word.
 */
export class UsageMeter {
  private readonly queues = new Map<string, Promise<void>>();
  /** The person's time zone, for Today and the last 7 days; UTC when unset. */
  zoneOf?: (owner: string) => Promise<string>;
  constructor(
    private readonly db: Store,
    private readonly prices: Record<string, Price> = { ...PRICES, ...parsePrices() },
    private readonly now: () => Date = () => new Date(),
    private readonly minutePrices: Record<string, number> = {
      ...MINUTE_PRICES,
      ...parseMinutePrices(),
    },
    private readonly characterPrices: Record<string, number> = {
      ...CHARACTER_PRICES,
      ...parseCharacterPrices(),
    },
  ) {}
  /** A model's price from OpenRouter, unless a list price or MODEL_PRICES already has it. */
  addPrice(model: string, price: Price) {
    const name = modelName(model);
    if (!Object.keys(this.prices).some((key) => name.startsWith(key))) this.prices[name] = price;
  }
  /** What a line cost: live voice by the minute, models by the token. */
  private lineCost(line: UsageLine) {
    if (line.dollars !== undefined) return line.dollars;
    if (line.characters !== undefined) {
      const name = modelName(line.model);
      const key = Object.keys(this.characterPrices).find((k) => name.startsWith(k));
      return key ? ((this.characterPrices[key] ?? 0) * line.characters) / 1_000_000 : undefined;
    }
    if (line.seconds === undefined) return costOf(line.model, line, this.prices);
    const name = modelName(line.model);
    const key = Object.keys(this.minutePrices).find((k) => name.startsWith(k));
    return key ? ((this.minutePrices[key] ?? 0) * line.seconds) / 60 : undefined;
  }
  /** Adds a live voice conversation's seconds (a call of its own when `call` is set). */
  recordSeconds(owner: string, model: string, seconds: number, call = true): Promise<void> {
    return this.update(owner, "voice", model, (line) => {
      if (call) line.calls++;
      line.seconds = (line.seconds ?? 0) + Math.max(0, Math.round(seconds));
    });
  }
  /** Adds a recorded meeting's minutes of transcription (one meeting is one call). */
  recordTranscription(owner: string, model: string, seconds: number): Promise<void> {
    return this.update(owner, "meetings", model, (line) => {
      line.calls++;
      line.seconds = (line.seconds ?? 0) + Math.max(0, Math.round(seconds));
    });
  }
  /** Adds characters a text-to-speech voice spoke (not a call of its own). */
  recordCharacters(owner: string, model: string, characters: number): Promise<void> {
    return this.update(owner, "voice", model, (line) => {
      line.characters = (line.characters ?? 0) + Math.max(0, Math.round(characters));
    });
  }
  /** Adds one call whose cost the provider reported in dollars (a picture made). */
  recordCost(owner: string, kind: UsageKind, model: string, dollars: number): Promise<void> {
    console.log(
      `[OpenMuse] Model call: ${kind} · ${modelName(model)} · 1 made · $${dollars.toFixed(4)}`,
    );
    return this.update(owner, kind, model, (line) => {
      line.calls++;
      line.dollars = (line.dollars ?? 0) + Math.max(0, dollars);
    });
  }
  /** What one line of usage would cost, in dollars; undefined without a known price. */
  priceOf(model: string, amounts: { seconds?: number; characters?: number; tokens?: Tokens }) {
    const line: UsageLine = {
      kind: "voice",
      model: modelName(model),
      calls: 0,
      input: amounts.tokens?.input ?? 0,
      cacheRead: amounts.tokens?.cacheRead ?? 0,
      cacheWrite: amounts.tokens?.cacheWrite ?? 0,
      output: amounts.tokens?.output ?? 0,
      searches: 0,
      ...(amounts.seconds !== undefined ? { seconds: amounts.seconds } : {}),
      ...(amounts.characters !== undefined ? { characters: amounts.characters } : {}),
    };
    return this.lineCost(line);
  }
  /** Adds one call; calls for one person are saved one at a time so none are lost. */
  record(owner: string, kind: UsageKind, model: string, tokens: Tokens): Promise<void> {
    // One line per model call in the logs: what it was for, what it read and wrote, and its cost.
    const cost = this.cost(model, tokens);
    console.log(
      `[OpenMuse] Model call: ${kind} · ${modelName(model)} · read ${tokens.input + tokens.cacheRead + tokens.cacheWrite} (${tokens.cacheRead} cached) · wrote ${tokens.output}${tokens.searches ? ` · ${tokens.searches} searches` : ""} · ${cost === undefined ? "price unknown" : `$${cost.toFixed(4)}`}`,
    );
    return this.update(owner, kind, model, (line) => {
      line.calls++;
      for (const key of TOKEN_KEYS) line[key] += Math.max(0, Math.round(tokens[key] || 0));
    });
  }
  private update(
    owner: string,
    kind: UsageKind,
    model: string,
    change: (line: UsageLine) => void,
  ): Promise<void> {
    const name = modelName(model);
    const month = this.now().toISOString().slice(0, 7);
    const previous = this.queues.get(owner) ?? Promise.resolve();
    const at = this.now();
    const next = previous.then(async () => {
      const day = localDay(at, (await this.zoneOf?.(owner).catch(() => "UTC")) ?? "UTC");
      // The month (kept since the start) and the day (for Today and the last 7 days).
      for (const [collection, id] of [
        ["usage", month],
        ["usage-days", day],
      ] as const) {
        const current = (await this.db.get<UsageMonth>(owner, collection, id)) ?? {
          id,
          lines: [],
          updatedAt: "",
        };
        let line = current.lines.find((l) => l.kind === kind && l.model === name);
        if (!line) {
          line = {
            kind,
            model: name,
            calls: 0,
            input: 0,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
            searches: 0,
          };
          current.lines.push(line);
        }
        change(line);
        current.updatedAt = at.toISOString();
        await this.db.put(owner, collection, current);
      }
    });
    const settled = next.catch((error: unknown) => {
      console.warn(
        `[OpenMuse] Usage not saved: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    this.queues.set(owner, settled);
    void settled.then(() => {
      if (this.queues.get(owner) === settled) this.queues.delete(owner);
    });
    return settled;
  }
  /** What one model call cost, in dollars; undefined for a model without a known price. */
  cost(model: string, tokens: Tokens) {
    return costOf(model, tokens, this.prices);
  }
  /** A sink that records for one person and purpose without waiting. */
  sink(owner: string, kind: UsageKind): UsageSink {
    return (model, tokens) => void this.record(owner, kind, model, tokens);
  }
  /** One month's usage with estimated costs; the current month by default. */
  async month(owner: string, month = this.now().toISOString().slice(0, 7)) {
    const saved = await this.db.get<UsageMonth>(owner, "usage", month);
    const lines = (saved?.lines ?? []).map((line) => ({
      ...line,
      cost: this.lineCost(line),
    }));
    return {
      month,
      cost: lines.reduce((sum, line) => sum + (line.cost ?? 0), 0),
      calls: lines.reduce((sum, line) => sum + line.calls, 0),
      /** Minutes of live voice this month. */
      voiceMinutes:
        Math.round(
          lines
            .filter((line) => line.kind === "voice")
            .reduce((sum, line) => sum + (line.seconds ?? 0), 0) / 6,
        ) / 10,
      /** Models without a price, whose cost is left out. */
      unpriced: [...new Set(lines.filter((l) => l.cost === undefined).map((l) => l.model))],
      lines: lines.sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0)),
    };
  }
  private totals(lines: UsageLine[]): UsageTotals {
    return {
      cost: lines.reduce((sum, line) => sum + (this.lineCost(line) ?? 0), 0),
      calls: lines.reduce((sum, line) => sum + line.calls, 0),
      tokens: lines.reduce(
        (sum, line) => sum + line.input + line.cacheRead + line.cacheWrite + line.output,
        0,
      ),
    };
  }
  /**
   * Today, the last 7 days (today and the six before, in the person's time zone) and all time.
   * Days are kept from 2026-10-06; `since` is the first day counted, so a shorter stretch can say
   * so. All time adds up every month since the start.
   */
  async periods(owner: string) {
    const zone = (await this.zoneOf?.(owner).catch(() => "UTC")) ?? "UTC";
    const at = this.now();
    const week = Array.from({ length: 7 }, (_, i) =>
      localDay(new Date(at.getTime() - i * DAY), zone),
    );
    const days = await this.db.list<UsageDay>(owner, "usage-days");
    const months = await this.db.list<UsageMonth>(owner, "usage");
    const inWeek = days.filter((day) => week.includes(day.id));
    return {
      today: this.totals(days.find((day) => day.id === week[0])?.lines ?? []),
      week: this.totals(inWeek.flatMap((day) => day.lines)),
      all: this.totals(months.flatMap((month) => month.lines)),
      since: days.map((day) => day.id).sort()[0] ?? week[0],
    };
  }
  /** Earlier months, newest first, with their totals. */
  async history(owner: string) {
    const months = await this.db.list<UsageMonth>(owner, "usage");
    return Promise.all(
      months
        .map((m) => m.id)
        .sort()
        .reverse()
        .slice(0, 12)
        .map(async (id) => {
          const { month, cost, calls } = await this.month(owner, id);
          return { month, cost, calls };
        }),
    );
  }
}
