import { Mic, Move, SkipForward } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { sayAsNeddy, stopSaying } from "./neddy-voice";
import { Button, colors, s } from "./ui";
import { useWorkspace } from "./workspace";

/**
 * A gadget on the web, and its host (apps/server/src/gadgets/kit.ts is the other end). The gadget runs in
 * a sandbox with no network and no access to this app; what it can't do itself it asks for by message:
 * say a line in Neddy's voice, listen for an answer, read the phone's motion, buzz, keep a small saved
 * value. Messages are only taken from this frame, and each is checked and capped here.
 */
type Ask =
  | { type: "say"; id: number; text: string }
  | { type: "listen"; id: number; prompt?: string; choices?: string[] }
  | { type: "motion" }
  | { type: "vibrate"; pattern?: number | number[] }
  | { type: "save"; key: string; value: string }
  | { type: "load"; id: number; key: string }
  | { type: "error"; message: string }
  | { type: "ready" };

type Recognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
function recognizer() {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => Recognition) | undefined;
}
const motionNeedsAsking = () => {
  const D = (
    window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }
  ).DeviceMotionEvent;
  return typeof D?.requestPermission === "function";
};
/** Lines said in a row before the gadget has to wait: a quiz asks one at a time anyway. */
const SAYS_PER_MINUTE = 30;
const storeKey = (id: string, key: string) => `neddy.gadget.${id}.${key.slice(0, 40)}`;

export default function GadgetFrame({
  id,
  document,
  title,
  height,
  onProblem,
  dark = false,
}: {
  id: string;
  document: string;
  title: string;
  height: number;
  /** The app's theme: the gadget follows it, not the phone's setting. */
  dark?: boolean;
  /** The gadget's script failed (the first message, once per opening). */
  onProblem?: (message: string) => void;
}) {
  const { api } = useWorkspace();
  const frame = useRef<HTMLIFrameElement | null>(null);
  // Inside Neddy the sheet already shows the name, so the gadget's own big title is hidden; and its
  // colours follow the app's theme.
  const shown = `${document}<style>.g-title{display:none}:root{color-scheme:${dark ? "dark" : "light"}}${
    dark
      ? ":root{--bg:#120E1C;--fg:#F6F2FF;--soft:#B8AECB;--card:#1E1830;--line:rgba(246,242,255,.16)}"
      : ":root{--bg:#FFF8F0;--fg:#1B1430;--soft:#6B5F80;--card:#FFFFFF;--line:rgba(27,20,48,.14)}"
  }</style>`;
  const [listening, setListening] = useState<{ id: number; prompt?: string; choices: string[] }>();
  const [hearing, setHearing] = useState(false);
  const [typed, setTyped] = useState("");
  const [heardTrouble, setHeardTrouble] = useState("");
  const [askMotion, setAskMotion] = useState(false);
  const motionOn = useRef(false);
  const said = useRef<number[]>([]);
  const problem = useRef(false);
  const heard = useRef<Recognition | null>(null);

  const reply = useCallback((answerId: number, value: unknown) => {
    frame.current?.contentWindow?.postMessage(
      { neddyGadget: 1, type: "answer", id: answerId, value },
      "*",
    );
  }, []);

  const motion = useCallback((e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    const b = e.acceleration;
    frame.current?.contentWindow?.postMessage(
      {
        neddyGadget: 1,
        type: "motion",
        gx: a?.x ?? 0,
        gy: a?.y ?? 0,
        gz: a?.z ?? 0,
        ax: b?.x ?? null,
        ay: b?.y ?? null,
        az: b?.z ?? null,
      },
      "*",
    );
  }, []);
  const startMotion = useCallback(() => {
    if (motionOn.current) return;
    motionOn.current = true;
    setAskMotion(false);
    let last = 0;
    const throttled = (e: DeviceMotionEvent) => {
      const now = Date.now();
      if (now - last < 45) return;
      last = now;
      motion(e);
    };
    window.addEventListener("devicemotion", throttled);
    stopMotion.current = () => window.removeEventListener("devicemotion", throttled);
  }, [motion]);
  const stopMotion = useRef<() => void>(() => undefined);

  const say = useCallback(
    async (sayId: number, text: string) => {
      const now = Date.now();
      said.current = said.current.filter((at) => now - at < 60_000);
      if (said.current.length >= SAYS_PER_MINUTE) return reply(sayId, false);
      said.current.push(now);
      const line = text.replace(/\s+/g, " ").trim().slice(0, 300);
      if (!line) return reply(sayId, false);
      if (await sayAsNeddy(api, line)) return reply(sayId, true);
      // No Neddy voice here (calls on another voice, or it's resting): the device's own.
      try {
        const u = new SpeechSynthesisUtterance(line);
        const done = () => reply(sayId, true);
        u.onend = done;
        u.onerror = done;
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
        setTimeout(done, 1500 + line.length * 90);
      } catch {
        reply(sayId, false);
      }
    },
    [api, reply],
  );

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as (Ask & { neddyGadget?: number }) | undefined;
      if (m?.neddyGadget !== 1 || typeof m.type !== "string") return;
      if (m.type === "say" && typeof m.id === "number") void say(m.id, String(m.text ?? ""));
      else if (m.type === "listen" && typeof m.id === "number") {
        setTyped("");
        setHeardTrouble("");
        setListening({
          id: m.id,
          prompt: String(m.prompt ?? "").slice(0, 80) || undefined,
          choices: Array.isArray(m.choices)
            ? m.choices.slice(0, 8).map((c) => String(c).slice(0, 24))
            : [],
        });
      } else if (m.type === "motion") {
        if (motionNeedsAsking()) setAskMotion(true);
        else startMotion();
      } else if (m.type === "vibrate") {
        const pattern = Array.isArray(m.pattern)
          ? m.pattern.slice(0, 10).map((n) => Math.min(1000, Math.max(0, Number(n) || 0)))
          : Math.min(1000, Math.max(0, Number(m.pattern) || 60));
        try {
          navigator.vibrate?.(pattern);
        } catch {
          // Not on this phone.
        }
      } else if (m.type === "save") {
        try {
          localStorage.setItem(storeKey(id, String(m.key)), String(m.value).slice(0, 4000));
        } catch {
          // Private browsing: kept for this visit only (the kit's own copy).
        }
      } else if (m.type === "load" && typeof m.id === "number") {
        let value: string | null = null;
        try {
          value = localStorage.getItem(storeKey(id, String(m.key)));
        } catch {
          value = null;
        }
        reply(m.id, value);
      } else if (m.type === "error" && !problem.current) {
        problem.current = true;
        onProblem?.(String(m.message ?? "").slice(0, 200));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [id, onProblem, reply, say, startMotion]);
  // Closing the gadget stops anything it started.
  useEffect(
    () => () => {
      stopMotion.current();
      stopSaying();
      heard.current?.stop();
      try {
        speechSynthesis.cancel();
      } catch {
        // Nothing was speaking.
      }
    },
    [],
  );

  const answer = (text: string) => {
    if (!listening) return;
    heard.current?.stop();
    setHearing(false);
    reply(listening.id, text.trim().slice(0, 200));
    setListening(undefined);
  };
  const talk = () => {
    const R = recognizer();
    if (!R || !listening) return;
    try {
      const r = new R();
      r.lang = navigator.language || "en-US";
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = (e) => answer(e.results[0]?.[0]?.transcript ?? "");
      r.onerror = () => {
        setHearing(false);
        setHeardTrouble(
          listening.choices.length
            ? "Couldn’t hear that. Tap an answer or type it."
            : "Couldn’t hear that. Type your answer instead.",
        );
      };
      r.onend = () => setHearing(false);
      heard.current = r;
      setHearing(true);
      r.start();
    } catch {
      setHearing(false);
    }
  };
  const canTalk = Boolean(recognizer());

  return (
    <View>
      {/* Asked above the gadget, not over it: its own buttons sit at the bottom. */}
      {askMotion && (
        <View
          style={[
            s.row,
            {
              gap: 10,
              minHeight: 56,
              paddingHorizontal: 12,
              paddingVertical: 6,
              backgroundColor: colors.card,
              borderBottomWidth: 1,
              borderBottomColor: colors.line,
            },
          ]}
        >
          <Move size={20} color={colors.text} />
          <Text
            style={{ flex: 1, fontSize: 13, lineHeight: 17, fontWeight: "700", color: colors.text }}
          >
            Motion needs your OK.
          </Text>
          <View style={[s.row, { gap: 6 }]}>
            <Button
              primary
              onPress={() => {
                const D = (
                  window as unknown as {
                    DeviceMotionEvent: { requestPermission: () => Promise<string> };
                  }
                ).DeviceMotionEvent;
                void D.requestPermission()
                  .then((state) => (state === "granted" ? startMotion() : setAskMotion(false)))
                  .catch(() => setAskMotion(false));
              }}
            >
              Allow
            </Button>
            <Button onPress={() => setAskMotion(false)}>Not now</Button>
          </View>
        </View>
      )}
      <View style={{ height, position: "relative" }}>
        <iframe
          ref={frame}
          title={title}
          srcDoc={shown}
          sandbox="allow-scripts allow-modals"
          allow="autoplay"
          referrerPolicy="no-referrer"
          style={{
            height,
            width: "100%",
            border: 0,
            background: dark ? "#120E1C" : "#FFF8F0",
            colorScheme: dark ? "dark" : "light",
            display: "block",
          }}
        />
        {listening && (
          <View style={panel} role="dialog" aria-label="Your answer">
            <Text style={[s.text, { fontWeight: "800", fontSize: 18 }]}>
              {listening.prompt ?? "Your answer"}
            </Text>
            {listening.choices.length > 0 && (
              <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                {listening.choices.map((choice) => (
                  <Button key={choice} onPress={() => answer(choice)}>
                    {choice}
                  </Button>
                ))}
              </View>
            )}
            <View style={[s.row, { gap: 8, flexWrap: "wrap", alignItems: "center" }]}>
              {canTalk && (
                <Button primary icon={Mic} busy={hearing} onPress={talk}>
                  {hearing ? "Listening…" : "Tap to talk"}
                </Button>
              )}
              <TextInput
                value={typed}
                onChangeText={setTyped}
                onSubmitEditing={() => answer(typed)}
                placeholder={canTalk ? "or type it" : "Type your answer"}
                aria-label="Type your answer"
                placeholderTextColor={colors.muted}
                style={{
                  flex: 1,
                  minWidth: 120,
                  minHeight: 48,
                  borderRadius: 14,
                  borderWidth: 1.5,
                  borderColor: colors.edge,
                  paddingHorizontal: 14,
                  color: colors.text,
                  fontSize: 16,
                }}
              />
              {!!typed.trim() && <Button onPress={() => answer(typed)}>Send</Button>}
              <Button icon={SkipForward} onPress={() => answer("")}>
                Skip
              </Button>
            </View>
            {!!heardTrouble && (
              <Text role="alert" style={[s.small, { color: colors.text }]}>
                {heardTrouble}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

const panel = {
  position: "absolute" as const,
  left: 10,
  right: 10,
  bottom: 10,
  padding: 14,
  gap: 12,
  borderRadius: 20,
  backgroundColor: colors.card,
  borderWidth: 1,
  borderColor: colors.line,
  shadowColor: "#000",
  shadowOpacity: 0.25,
  shadowRadius: 24,
  shadowOffset: { width: 0, height: 8 },
};
