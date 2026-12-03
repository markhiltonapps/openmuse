// Tavus CVI, browser side: joins the conversation's private Daily room, shows
// the face in the page's own <video>, and talks to Tavus over app messages
// (transcript lines, speaking state, tool calls and tool results).

import type { DailyCall, DailyEventObjectAppMessage, DailyEventObjectTrack } from "@daily-co/daily-js";
import { PERSONA_NAME } from "./persona";

export interface TavusHooks {
  video: HTMLVideoElement;
  audio: HTMLAudioElement;
  onStatus(text: string): void;
  /** The face's video is on screen. */
  onPresented(): void;
  onSpeaking(speaking: boolean): void;
  onLine(who: "you" | "persona", text: string): void;
  /** Runs a tool the PAL called and returns its result. */
  onTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  onEnded(message: string): void;
}

interface Started {
  conversationId: string;
  conversationUrl: string;
  meetingToken?: string;
}

interface TavusEvent {
  event_type?: string;
  conversation_id?: string;
  properties?: Record<string, unknown>;
}

export class TavusCall {
  private call: DailyCall | null = null;
  private conversationId: string | null = null;
  private presented = false;
  private ended = false;
  private readonly toolCalls = new Set<string>();

  constructor(private readonly hooks: TavusHooks) {}

  get live(): boolean {
    return this.call !== null;
  }

  async start(request: { visitorId: string; timezone: string }): Promise<void> {
    this.presented = false;
    this.ended = false;
    this.toolCalls.clear();
    this.hooks.onStatus("Connecting…");

    const response = await fetch("/api/tavus-conversation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    const data = (await response.json().catch(() => ({}))) as Partial<Started> & { error?: string };
    if (!response.ok || !data.conversationUrl || !data.conversationId) {
      throw new Error(
        response.status === 429
          ? "We've hit the call limit for now. Try again later."
          : (data.error ?? `Couldn't start the call (${response.status}).`),
      );
    }
    this.conversationId = data.conversationId;
    this.hooks.onStatus(`${PERSONA_NAME} is getting ready. This can take a few seconds.`);

    // Loaded only when someone picks Tavus, so the Nuance page stays light.
    const { default: Daily } = await import("@daily-co/daily-js");
    const call = Daily.createCallObject({
      startVideoOff: true, // The visitor's camera stays off.
      startAudioOff: false,
      subscribeToTracksAutomatically: true,
    });
    this.call = call;

    call.on("track-started", (event) => this.onTrack(event));
    call.on("app-message", (event) => void this.onMessage(event));
    call.on("participant-left", (event) => {
      if (!event.participant.local) void this.finish(`${PERSONA_NAME} left the call.`);
    });
    call.on("left-meeting", () => void this.finish("Call ended."));
    call.on("camera-error", () => {
      void this.finish("Microphone access was blocked. Allow it in your browser and try again.");
    });
    call.on("error", (event) => {
      console.error("Daily error", event);
      void this.finish("The connection dropped.");
    });

    try {
      await call.join({ url: data.conversationUrl, token: data.meetingToken });
    } catch (error) {
      // An event handler may already have ended the call and said why.
      if (this.ended) return;
      await this.finish(null);
      throw error instanceof Error ? error : new Error("The call couldn't connect.");
    }
  }

  async stop(): Promise<void> {
    await this.finish("Call ended.");
  }

  async setMuted(muted: boolean): Promise<void> {
    this.call?.setLocalAudio(!muted);
  }

  /** For page unload: ends the Tavus conversation even as the page closes. */
  endOnUnload(): void {
    if (!this.conversationId) return;
    navigator.sendBeacon(
      "/api/tavus-end",
      new Blob([JSON.stringify({ conversationId: this.conversationId })], { type: "text/plain" }),
    );
    this.conversationId = null;
  }

  // --- Internals -------------------------------------------------------------

  private onTrack(event: DailyEventObjectTrack) {
    if (!event.participant || event.participant.local) return;
    if (event.type === "video") {
      this.hooks.video.srcObject = new MediaStream([event.track]);
      void this.hooks.video.play().catch(() => {});
      if (!this.presented) {
        this.presented = true;
        this.hooks.onPresented();
      }
    } else if (event.type === "audio") {
      this.hooks.audio.srcObject = new MediaStream([event.track]);
      void this.hooks.audio.play().catch(() => {});
    }
  }

  private async onMessage(event: DailyEventObjectAppMessage<TavusEvent>) {
    const message = event.data;
    const type = message?.event_type ?? "";
    const props = message?.properties ?? {};

    if (type === "conversation.utterance") {
      const text = typeof props.speech === "string" ? props.speech.trim() : "";
      // Tavus repeats each PAL turn with the legacy role "replica": skip that copy.
      if (!text || props.role === "replica") return;
      this.hooks.onLine(props.role === "user" ? "you" : "persona", text);
      return;
    }
    if (type.endsWith(".started_speaking") || type.endsWith(".stopped_speaking")) {
      if (type.includes(".user.")) return;
      this.hooks.onSpeaking(type.endsWith(".started_speaking"));
      return;
    }
    if (type === "conversation.tool_call") {
      await this.runTool(props);
    }
  }

  private async runTool(props: Record<string, unknown>) {
    const id = typeof props.tool_call_id === "string" ? props.tool_call_id : "";
    const name = typeof props.name === "string" ? props.name : "";
    if (!id || !name || this.toolCalls.has(id)) return;
    this.toolCalls.add(id);

    let args: Record<string, unknown> = {};
    try {
      const raw = props.arguments;
      args = typeof raw === "string" ? (JSON.parse(raw || "{}") as Record<string, unknown>) : ((raw ?? {}) as Record<string, unknown>);
    } catch {
      // Leave args empty: the tool answers with what it needs.
    }

    const result = await this.hooks.onTool(name, args);
    // App messages are capped at 4 KB; tool results here are a few hundred bytes.
    this.call?.sendAppMessage(
      {
        message_type: "conversation",
        event_type: "conversation.tool_result",
        conversation_id: this.conversationId,
        properties: {
          tool_call_id: id,
          output: JSON.stringify(result),
          status: "error" in result ? "error" : "success",
        },
      },
      "*",
    );
  }

  /** Ends the call once; `null` skips the end message (the caller reports the error). */
  private async finish(message: string | null) {
    if (this.ended) return;
    this.ended = true;
    this.hooks.onSpeaking(false);
    const id = this.conversationId;
    this.conversationId = null;
    await this.teardown();
    // End it on Tavus's side too, so it stops counting minutes right away.
    if (id) {
      void fetch("/api/tavus-end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: id }),
        keepalive: true,
      }).catch(() => {});
    }
    if (message !== null) this.hooks.onEnded(message);
  }

  private async teardown() {
    const call = this.call;
    this.call = null;
    if (!call) return;
    await call.leave().catch(() => {});
    await call.destroy().catch(() => {});
    this.hooks.video.srcObject = null;
    this.hooks.audio.srcObject = null;
  }
}
