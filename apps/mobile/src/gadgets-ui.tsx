import {
  Link2,
  Link2Off,
  Pencil,
  Play,
  Plus,
  Share2,
  Trash2,
  Wand2,
  Watch,
} from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Share,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { z } from "zod";
import { useAgentWorkspace } from "./agent-workspace";
import { Emoji } from "./emoji";
import GadgetFrame from "./GadgetFrame";
import { GlossFill, OnGloss } from "./gloss";
import { useCallControls } from "./live-call";
import { unlockAudio } from "./neddy-voice";
import { dark, glass } from "./theme";
import { Button, Card, colors, ErrorNotice, Sheet, s } from "./ui";
import { useWorkspace } from "./workspace";

/**
 * Gadgets (owner, 2026-12-09): toys and tools Neddy makes from a sentence, front and centre on Home. The
 * Home card shows them as big tiles with a "Make one" tile first (ideas to start from when there are none);
 * a tile opens the player. Making and changing are said in words (the chat or a call), so tiles only put
 * the words in the message box, never send them. Review round 1 (visual, usability, copy) is in here.
 */
export interface GadgetView {
  id: string;
  title: string;
  description?: string;
  emoji: string;
  color: string;
  uses: string[];
  version: number;
  status: "building" | "ready" | "failed";
  stage?: string;
  change?: string;
  failedChange?: string;
  error?: string;
  copiedFrom?: string;
  ready: boolean;
  shared: boolean;
  updatedAt: string;
  /** Only for people with a watch: whether this gadget also plays there (its own small version), and what it said if it stopped. */
  watch?: { state: "ready" | "building" | "failed"; stopped?: string };
}
type Full = GadgetView & { document?: string; link: string | null };

/** One line about the watch version (people with a watch): there too, still being made, phone only, or stopped there. */
function OnTheWatch({
  watch,
  agent,
  onFix,
}: {
  watch: NonNullable<GadgetView["watch"]>;
  agent: string;
  /** stopped: what the watch said when it stopped; empty when its watch version never worked. */
  onFix: (stopped: string) => void;
}) {
  const failed = !watch.stopped && watch.state === "failed";
  const words = watch.stopped
    ? "It stopped working on your watch."
    : watch.state === "ready"
      ? "Ready for your watch too: open its menu and tap the sparkle."
      : watch.state === "building"
        ? "Making the watch version…"
        : "This one plays on the phone only for now.";
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Watch size={18} color={colors.muted} />
        <Text style={[s.muted, { flex: 1 }]}>{words}</Text>
      </View>
      {(!!watch.stopped || failed) && (
        <Button
          small
          icon={Wand2}
          style={{ alignSelf: "flex-start" }}
          onPress={() => onFix(watch.stopped ?? "")}
        >
          {failed
            ? `Ask ${agent} to make it work on the watch`
            : `Ask ${agent} to fix it on the watch`}
        </Button>
      )}
    </View>
  );
}

/** Ideas for an empty card: each puts a whole request in the message box, to change before sending. */
export const GADGET_IDEAS = [
  {
    emoji: "🎱",
    label: "Magic 8-Ball",
    color: "#5B4BD6",
    ask: "Make me a gadget: a Magic 8-Ball that answers out loud when I shake my phone or tap it.",
  },
  {
    emoji: "🧮",
    label: "Math quiz",
    color: "#19A39A",
    ask: "Make me a gadget: a math quiz for my 7-year-old that asks out loud and cheers when they get it right.",
  },
  {
    emoji: "💨",
    label: "Whoopee cushion",
    color: "#FF5A8A",
    ask: "Make me a gadget: a whoopee cushion that makes a really loud fart when I tap it or sit on my phone.",
  },
] as const;

const SQUARE = 76;
const GAP = 10;
const ink = () => (glass ? "#FFFFFF" : colors.text);
const soft = () => (glass ? "rgba(255,255,255,0.82)" : colors.muted);
const dashed = () => (glass ? "rgba(255,255,255,0.45)" : colors.edge);

/** A shade darker, for the tile's gloss. */
function darker(hex: string) {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!n) return "#B8303A";
  const c = [0, 2, 4].map((i) => Math.round(Number.parseInt(n.slice(i, i + 2), 16) * 0.62));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Anything that changes the list (made, deleted, copied) tells every list on screen to look again. */
const changed = new Set<() => void>();
export function gadgetsChanged() {
  for (const reload of changed) reload();
}

/** Their gadgets, kept fresh while one is being made, and after anything that changes them. */
export function useGadgets() {
  const { api } = useWorkspace();
  const [list, setList] = useState<GadgetView[]>();
  const [available, setAvailable] = useState(true);
  // Paused while they're made reliable (the server's GADGETS_PAUSED): nothing about gadgets shows.
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(
    () =>
      api
        .request<{ available: boolean; paused?: boolean; gadgets: GadgetView[] }>("/api/gadgets")
        .then(
          (value) => {
            setList(value.gadgets);
            setAvailable(value.available);
            setPaused(value.paused === true);
            setFailed(false);
          },
          // A failed look never pretends there are none.
          () => setFailed(true),
        ),
    [api],
  );
  useEffect(() => {
    void load();
    const reload = () => void load();
    changed.add(reload);
    return () => {
      changed.delete(reload);
    };
  }, [load]);
  const building = list?.some((g) => g.status === "building");
  useEffect(() => {
    // Often while one is being made; otherwise now and then, for one made by voice.
    const timer = setInterval(() => void load(), building ? 3000 : 60_000);
    return () => clearInterval(timer);
  }, [building, load]);
  return { list, available, paused, failed, reload: load };
}

/** How many columns fit, and how wide each is, so the grid sits centred in its card. */
function columns(width: number) {
  const cols = Math.max(3, Math.floor((width + GAP) / (SQUARE + 18 + GAP)));
  return { cols, colW: width > 0 ? (width - GAP * (cols - 1)) / cols : SQUARE + 18 };
}

function Square({
  id,
  color,
  emoji,
  dim,
}: {
  id: string;
  color: string;
  emoji: string;
  dim?: boolean;
}) {
  return (
    <View
      style={{
        width: SQUARE,
        height: SQUARE,
        borderRadius: 24,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <GlossFill id={id} from={color} to={darker(color)} angle="tilted" shine={0.5} radius={24} />
      <OnGloss>
        <View style={{ opacity: dim ? 0.55 : 1 }}>
          <Emoji char={emoji} size={Math.round(SQUARE * 0.56)} />
        </View>
      </OnGloss>
    </View>
  );
}

const pressedStyle = (pressed: boolean, width: number) => ({
  width,
  alignItems: "center" as const,
  gap: 6,
  opacity: pressed ? 0.8 : 1,
  transform: [{ scale: pressed ? 0.96 : 1 }],
});
const labelStyle = () => ({
  color: ink(),
  fontSize: 13,
  fontWeight: "700" as const,
  textAlign: "center" as const,
  lineHeight: 17,
});

export function GadgetTile({
  gadget,
  onPress,
  width = SQUARE + 18,
}: {
  gadget: GadgetView;
  onPress: () => void;
  width?: number;
}) {
  const making = gadget.status === "building";
  const failed = gadget.status === "failed" && !gadget.ready;
  const shown = failed ? "Didn’t work" : making && !gadget.ready ? "Making…" : gadget.title;
  const name = failed
    ? `Didn’t work: ${gadget.title}. Opens it to try again`
    : making && !gadget.ready
      ? `Making… ${gadget.title === "New gadget" ? "your gadget" : gadget.title}. Opens it to see how it’s going`
      : `${gadget.title}${making ? ", making a change" : ""}. Opens it to play`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={() => {
        unlockAudio();
        onPress();
      }}
      style={({ pressed }) => pressedStyle(pressed, width)}
    >
      <View>
        <Square
          id={`gadget-${gadget.id}`}
          color={gadget.color}
          emoji={gadget.emoji}
          dim={(making && !gadget.ready) || failed}
        />
        {(making || failed) && (
          <View
            style={{
              position: "absolute",
              right: 8,
              bottom: 8,
              width: 26,
              height: 26,
              borderRadius: 13,
              borderWidth: 2,
              borderColor: "rgba(255,255,255,0.9)",
              backgroundColor: failed ? colors.danger : "rgba(0,0,0,0.5)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {failed ? (
              <Text style={{ color: "#FFFFFF", fontWeight: "900", fontSize: 14 }}>!</Text>
            ) : (
              <ActivityIndicator size="small" color="#FFFFFF" />
            )}
          </View>
        )}
      </View>
      <Text numberOfLines={2} style={labelStyle()}>
        {shown}
      </Text>
    </Pressable>
  );
}

function MakeTile({
  label,
  onPress,
  width = SQUARE + 18,
}: {
  label: string;
  onPress: () => void;
  width?: number;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}. Opens the chat to say what your gadget should be`}
      onPress={onPress}
      style={({ pressed }) => pressedStyle(pressed, width)}
    >
      <View
        style={{
          width: SQUARE,
          height: SQUARE,
          borderRadius: 24,
          borderWidth: 2,
          borderStyle: "dashed",
          borderColor: dashed(),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Plus size={30} color={ink()} strokeWidth={2.4} />
      </View>
      <Text numberOfLines={2} style={labelStyle()}>
        {label}
      </Text>
    </Pressable>
  );
}

function IdeaTile({ idea, width }: { idea: (typeof GADGET_IDEAS)[number]; width: number }) {
  const { draft } = useWorkspace();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${idea.label}. Puts the idea in the message box to change or send`}
      onPress={() => draft(idea.ask)}
      style={({ pressed }) => pressedStyle(pressed, width)}
    >
      <Square id={`idea-${idea.label}`} color={idea.color} emoji={idea.emoji} />
      <Text numberOfLines={2} style={labelStyle()}>
        {idea.label}
      </Text>
    </Pressable>
  );
}

/** Rows the card showed last time, so it keeps its height while it loads (nothing moves under a thumb). */
const ROWS_KEY = "neddy.gadgets.rows";
function rememberedRows() {
  try {
    const n = Number(globalThis.localStorage?.getItem(ROWS_KEY));
    return n === 1 || n === 2 ? n : 0;
  } catch {
    return 0;
  }
}
const heightFor = (rows: number) => (rows ? rows * 122 + (rows - 1) * 14 : 160);

/**
 * What the Home card holds: Make one, then their gadgets (newest first, as many as two rows hold), or
 * ideas to start from when there are none. `onHidden` says how many didn't fit (for "See all").
 */
export function GadgetsRow({
  list,
  available,
  failed,
  onOpen,
  onHidden,
}: {
  list: GadgetView[] | undefined;
  available: boolean;
  failed?: boolean;
  onOpen: (id: string) => void;
  onHidden?: (hidden: number) => void;
}) {
  const { draft } = useWorkspace();
  const { data } = useAgentWorkspace();
  const agent = data?.identity.name || "Neddy";
  const [width, setWidth] = useState(0);
  const [rows] = useState(rememberedRows);
  const { cols, colW } = columns(width);
  const fit = Math.max(2, cols * 2 - 1);
  const hidden = list ? Math.max(0, list.length - fit) : 0;
  useEffect(() => onHidden?.(hidden), [hidden, onHidden]);
  const shownRows = list?.length ? (list.length + 1 <= cols ? 1 : 2) : 0;
  useEffect(() => {
    if (!list) return;
    try {
      globalThis.localStorage?.setItem(ROWS_KEY, String(shownRows));
    } catch {
      // Private browsing: the card just doesn't remember its height.
    }
  }, [list, shownRows]);
  const measure = (e: { nativeEvent: { layout: { width: number } } }) =>
    setWidth(e.nativeEvent.layout.width);
  if (!list)
    return (
      <View onLayout={measure} style={{ minHeight: heightFor(rows), justifyContent: "center" }}>
        {failed && (
          <Text style={[s.small, { color: soft() }]}>
            Couldn’t load your gadgets. Trying again…
          </Text>
        )}
      </View>
    );
  if (!available && !list.length)
    return <Text style={[s.small, { color: soft() }]}>Gadgets aren’t switched on here yet.</Text>;
  const make = () => draft("Make me a gadget: ");
  if (!list.length)
    return (
      <View onLayout={measure} style={{ gap: 12 }}>
        <Text style={{ color: soft(), fontSize: 14, lineHeight: 20 }}>
          Say what you want and {agent} makes it: a game, a toy, a silly sound.
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP }}>
          <MakeTile label="Your idea" onPress={make} width={colW} />
          {GADGET_IDEAS.slice(0, Math.max(2, cols - 1)).map((idea) => (
            <IdeaTile key={idea.label} idea={idea} width={colW} />
          ))}
        </View>
      </View>
    );
  return (
    <View
      onLayout={measure}
      style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP, rowGap: 14 }}
    >
      <MakeTile label="Make one" onPress={make} width={colW} />
      {list.slice(0, fit).map((g) => (
        <GadgetTile key={g.id} gadget={g} width={colW} onPress={() => onOpen(g.id)} />
      ))}
    </View>
  );
}

/** All their gadgets, as tiles (Home › Gadgets › See all, and "show my gadgets"). */
export function GadgetsSheet({ onClose }: { onClose: () => void }) {
  const { draft } = useWorkspace();
  const { list, failed, paused, reload } = useGadgets();
  const [open, setOpen] = useState<string>();
  const [said, setSaid] = useState("");
  const [width, setWidth] = useState(0);
  const { colW } = columns(width);
  return (
    <Sheet title="Gadgets" subtitle="Your toys and tools, to play and share" onClose={onClose} fill>
      {/* Always mounted, so what happened (a delete) is read out when it changes. */}
      <Text role="status" style={[s.small, { color: colors.muted }]}>
        {said}
      </Text>
      {paused ? (
        <Text style={[s.text, { color: soft() }]}>
          Gadgets are paused while we make them more reliable. They’ll be back soon.
        </Text>
      ) : !list ? (
        failed ? (
          <ErrorNotice error="Couldn’t load your gadgets. Try again in a moment." />
        ) : (
          <ActivityIndicator color={colors.blueDark} style={{ padding: 40 }} />
        )
      ) : !list.length ? (
        <GadgetsRow list={list} available onOpen={setOpen} />
      ) : (
        <View
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP, rowGap: 16 }}
        >
          <MakeTile label="Make one" width={colW} onPress={() => draft("Make me a gadget: ")} />
          {list.map((g) => (
            <GadgetTile key={g.id} gadget={g} width={colW} onPress={() => setOpen(g.id)} />
          ))}
        </View>
      )}
      {open && (
        <GadgetSheet
          id={open}
          onClose={() => {
            setOpen(undefined);
            void reload();
          }}
          onDeleted={(title) => setSaid(`Deleted ${title}.`)}
        />
      )}
    </Sheet>
  );
}

/** Hands a link over in the same tap: the phone's share sheet, or a copy on a computer. */
async function handOver(url: string, title: string): Promise<string> {
  if (Platform.OS === "web" && typeof navigator !== "undefined") {
    if (navigator.share && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
      try {
        await navigator.share({ title, url });
        return "";
      } catch (e) {
        // Cancelled is fine; anything else, copy instead.
        if (e instanceof Error && e.name === "AbortError") return "";
      }
    }
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(url);
      return "Link copied.";
    }
  }
  await Share.share({ message: url, title });
  return "";
}

function GadgetShare({
  gadget,
  link,
  onChange,
}: {
  gadget: GadgetView;
  link?: string;
  onChange: () => void;
}) {
  const { api } = useWorkspace();
  const [busy, setBusy] = useState("");
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  const [stopped, setStopped] = useState<string>();
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(undoTimer.current), []);
  const request = async (path: string, body: object) => {
    setError("");
    try {
      await api.request(path, body);
      onChange();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  // Making the link is one tap; sharing it is the next, so the phone allows its share sheet.
  const make = async (restore?: string) => {
    setBusy("make");
    if (await request(`/api/gadgets/${gadget.id}/share`, restore ? { restore } : {})) {
      setStopped(undefined);
      setSaid(restore ? "Sharing is back on, with the same link." : "Your link is ready.");
    }
    setBusy("");
  };
  const share = async () => {
    if (!link) return;
    setError("");
    try {
      setSaid(await handOver(link, gadget.title));
    } catch {
      setSaid("Couldn’t open sharing. Tap Share the link again.");
    }
  };
  const stop = async () => {
    setBusy("stop");
    const old = link;
    if (await request(`/api/gadgets/${gadget.id}/unshare`, {})) {
      setSaid("Sharing stopped. The link doesn’t work any more.");
      setStopped(old);
      clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setStopped(undefined), 15_000);
    }
    setBusy("");
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
        {link ? (
          <>
            <Button primary icon={Share2} onPress={() => void share()}>
              Share the link
            </Button>
            <Button icon={Link2Off} busy={busy === "stop"} onPress={() => void stop()}>
              Stop sharing
            </Button>
          </>
        ) : stopped ? (
          <Button primary icon={Link2} busy={busy === "make"} onPress={() => void make(stopped)}>
            Undo
          </Button>
        ) : (
          <Button primary icon={Link2} busy={busy === "make"} onPress={() => void make()}>
            Share
          </Button>
        )}
      </View>
      {/* Always mounted, so the result is read out when it changes. */}
      <Text role="status" style={[s.small, { color: colors.muted, minHeight: said ? 18 : 0 }]}>
        {said}
      </Text>
      {!!link && (
        <Text selectable style={[s.small, { color: colors.text }]}>
          {link}
        </Text>
      )}
      {!!link && (
        <Text style={[s.small, { color: colors.muted }]}>
          Anyone with the link can play it, even without Neddy, and they’ll see any changes you make
          later. People with Neddy can add their own copy. It works until you stop sharing.
        </Text>
      )}
      <ErrorNotice error={error} />
    </View>
  );
}

/** A live call holds the microphone and talks: a gadget plays after it, never over it. */
function OnACall({ onPlay }: { onPlay: () => void }) {
  return (
    <Card style={{ gap: 10 }}>
      <Text style={[s.text, { fontWeight: "700" }]}>
        You’re on a call. A gadget can’t play while you’re talking.
      </Text>
      <Button primary icon={Play} style={{ alignSelf: "flex-start" }} onPress={onPlay}>
        End the call and play
      </Button>
    </Card>
  );
}

/** Out of the layout but read out (an always-mounted live region, CLAUDE.md lesson). */
const hiddenStatus = {
  position: "absolute" as const,
  width: 1,
  height: 1,
  opacity: 0,
  overflow: "hidden" as const,
  pointerEvents: "none" as const,
};

/** One gadget, full size: play it, share it, change it (in words) or delete it. */
export function GadgetSheet({
  id,
  onClose,
  onDeleted,
  added,
}: {
  id: string;
  onClose: () => void;
  /** Said in the sheet underneath (a toast would be hidden behind it). */
  onDeleted?: (title: string) => void;
  /** Opened from a share link: "new" just added, "already" had it. */
  added?: "new" | "already";
}) {
  const { api, draft, notify } = useWorkspace();
  const { data } = useAgentWorkspace();
  const agent = data?.identity.name || "Neddy";
  const call = useCallControls();
  const { height } = useWindowDimensions();
  const [gadget, setGadget] = useState<Full>();
  // What's playing: a change that lands mid-game waits for a tap instead of restarting the game.
  const [playing, setPlaying] = useState<{ version: number; document: string }>();
  const [error, setError] = useState("");
  const [problem, setProblem] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState("");
  const [announce, setAnnounce] = useState("");
  // Opened without a tap (a share link): one tap first, so the phone allows sound.
  const [needsTap, setNeedsTap] = useState(added !== undefined);
  const load = useCallback(
    () =>
      api.request<Full>(`/api/gadgets/${id}`).then(
        (value) => {
          setGadget(value);
          if (value.document)
            setPlaying(
              (now) => now ?? { version: value.version, document: value.document as string },
            );
        },
        (e) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [api, id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const making = gadget?.status === "building";
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [making, load]);
  // Says when one being made is ready (or didn't work), for a screen reader.
  const wasMaking = useRef(false);
  useEffect(() => {
    if (making) wasMaking.current = true;
    else if (wasMaking.current && gadget) {
      wasMaking.current = false;
      setAnnounce(
        gadget.status === "failed" && !gadget.ready
          ? `${gadget.title} didn’t get made.`
          : `${gadget.title} is ready to play.`,
      );
      gadgetsChanged();
    }
  }, [making, gadget]);
  const fresh = gadget?.document && playing && gadget.version > playing.version;
  const remove = async () => {
    if (!gadget) return;
    setBusy("delete");
    try {
      await api.request(`/api/gadgets/${gadget.id}/delete`, {});
      // Said where the person will be: the sheet underneath, or Home's toast once this closes.
      if (onDeleted) onDeleted(gadget.title);
      else notify(`Deleted ${gadget.title}.`);
      gadgetsChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy("");
    }
  };
  const retry = async () => {
    if (!gadget) return;
    setBusy("retry");
    setError("");
    try {
      await api.request(`/api/gadgets/${gadget.id}/retry`, {});
      gadgetsChanged();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  // Anything that puts words in the message box closes every sheet (draft does), so the chat shows.
  const say = (words: string) => {
    onClose();
    draft(words);
  };
  const frameHeight = Math.max(380, Math.min(680, Math.round(height * 0.6)));
  const named = gadget && gadget.title !== "New gadget" ? gadget.title : "your gadget";
  return (
    <Sheet
      title={gadget ? gadget.title : "Gadget"}
      subtitle={
        gadget?.description ?? (gadget?.copiedFrom ? "Added from a share link" : `Made by ${agent}`)
      }
      titleLines={1}
      onClose={onClose}
      wide
    >
      <Text role="status" style={hiddenStatus}>
        {announce}
      </Text>
      {!gadget ? (
        error ? (
          <ErrorNotice error={error} />
        ) : (
          <ActivityIndicator color={colors.blueDark} style={{ padding: 40 }} />
        )
      ) : (
        <View style={{ gap: 14 }}>
          {added && (
            <Text style={[s.text, { fontWeight: "700" }]}>
              {added === "new" ? "Added to your gadgets." : "You already had this one."}
            </Text>
          )}
          {making && (
            <Card style={{ gap: 8, flexDirection: "row", alignItems: "center" }}>
              <ActivityIndicator color={colors.blueDark} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[s.text, { fontWeight: "700" }]}>
                  {gadget.ready ? "Making your change…" : `Making ${named}…`}{" "}
                  {gadget.stage ? `${gadget.stage}.` : ""}
                </Text>
                <Text style={s.small}>
                  {gadget.ready
                    ? `“${gadget.change ?? ""}” · the last version still plays below.`
                    : "It takes a minute or two. You can close this: you’ll get a notice when it’s ready, or if it doesn’t work."}
                </Text>
              </View>
            </Card>
          )}
          {gadget.status === "failed" && !gadget.ready && !making && (
            <View style={{ gap: 10 }}>
              <ErrorNotice error={`It didn’t get made. ${gadget.error ?? ""}`.trim()} />
              <Button
                primary
                icon={Wand2}
                busy={busy === "retry"}
                style={{ alignSelf: "flex-start" }}
                onPress={() => void retry()}
              >
                Try again
              </Button>
            </View>
          )}
          {!!gadget.error && gadget.ready && !making && (
            <View style={{ gap: 8 }}>
              <Text style={[s.small, { color: colors.muted }]}>
                The last change didn’t go in. {gadget.error} This is the version before it.
              </Text>
              {!!gadget.failedChange && (
                <Button
                  icon={Wand2}
                  busy={busy === "retry"}
                  style={{ alignSelf: "flex-start" }}
                  onPress={() => void retry()}
                >
                  Try the change again
                </Button>
              )}
            </View>
          )}
          {fresh && (
            <Button
              primary
              icon={Play}
              style={{ alignSelf: "flex-start" }}
              onPress={() =>
                setPlaying({ version: gadget.version, document: gadget.document as string })
              }
            >
              Your change is ready: play it
            </Button>
          )}
          {playing &&
            (call.phase === "on" ? (
              <OnACall onPlay={() => call.end()} />
            ) : (
              <View
                style={{
                  borderRadius: 18,
                  borderWidth: 1,
                  borderColor: colors.line,
                  overflow: "hidden",
                }}
              >
                <GadgetFrame
                  key={playing.version}
                  id={gadget.id}
                  document={playing.document}
                  title={gadget.title}
                  height={frameHeight}
                  dark={dark}
                  onProblem={setProblem}
                />
                {needsTap && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Tap to play ${gadget.title}`}
                    onPress={() => {
                      unlockAudio();
                      setNeedsTap(false);
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: "rgba(0,0,0,0.35)",
                    }}
                  >
                    <View
                      style={{
                        backgroundColor: gadget.color,
                        borderRadius: 999,
                        paddingHorizontal: 28,
                        paddingVertical: 14,
                      }}
                    >
                      <Text style={{ color: "#FFFFFF", fontSize: 20, fontWeight: "800" }}>
                        Tap to play
                      </Text>
                    </View>
                  </Pressable>
                )}
              </View>
            ))}
          {!!problem && (
            <View style={{ gap: 8 }}>
              <Text role="alert" style={[s.small, { color: colors.text }]}>
                Something in this gadget went wrong.
              </Text>
              <Button
                small
                icon={Wand2}
                style={{ alignSelf: "flex-start" }}
                onPress={() => say(`Fix my ${gadget.title}. It said: “${problem}”`)}
              >
                {`Ask ${agent} to fix it`}
              </Button>
            </View>
          )}
          {!!gadget.watch && gadget.ready && (
            <OnTheWatch
              watch={gadget.watch}
              agent={agent}
              onFix={(stopped) =>
                say(
                  stopped
                    ? `Fix my ${gadget.title} on the watch. It said: “${stopped}”`
                    : `Make my ${gadget.title} work on my watch.`,
                )
              }
            />
          )}
          {gadget.ready && (
            <View style={{ gap: 10 }}>
              <GadgetShare
                gadget={gadget}
                link={gadget.link ?? undefined}
                onChange={() => void load()}
              />
              <Button
                icon={Pencil}
                disabled={making}
                style={{ alignSelf: "flex-start" }}
                onPress={() => say(`Change my ${gadget.title}: `)}
              >
                Change it
              </Button>
            </View>
          )}
          {confirming ? (
            <View style={{ gap: 10 }}>
              <Text role="alert" style={s.text}>
                Delete {gadget.title}? {gadget.shared ? "Its share link stops working. " : ""}
                This can’t be undone.
              </Text>
              <View style={[s.row, { gap: 8, flexWrap: "wrap" }]}>
                <Button small disabled={busy === "delete"} onPress={() => setConfirming(false)}>
                  Keep it
                </Button>
                <Button
                  small
                  danger
                  icon={Trash2}
                  busy={busy === "delete"}
                  onPress={() => void remove()}
                >
                  Delete
                </Button>
              </View>
            </View>
          ) : (
            <Button
              small
              danger
              icon={Trash2}
              style={{ alignSelf: "flex-start" }}
              onPress={() => setConfirming(true)}
            >
              Delete gadget
            </Button>
          )}
          <Text style={[s.small, { color: colors.muted }]}>
            Gadgets run on their own: they can’t see your account, your messages, anything else in
            the app or the internet.
          </Text>
          {!!error && <ErrorNotice error={error} />}
        </View>
      )}
    </Sheet>
  );
}

const cardSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  emoji: z.string(),
  color: z.string(),
  status: z.enum(["building", "ready", "failed"]),
  ready: z.boolean().optional(),
  stage: z.string().optional(),
  change: z.string().optional(),
  error: z.string().optional(),
  uses: z.array(z.string()).optional(),
});
/** The gadget a tool's result is about (make_gadget, open_gadget), or nothing. */
export function gadgetFromResult(result: unknown) {
  let value = result;
  if (typeof result === "string")
    try {
      value = JSON.parse(result);
    } catch {
      return undefined;
    }
  const inner = (value as { gadget?: unknown } | undefined)?.gadget;
  const parsed = cardSchema.safeParse(inner);
  return parsed.success ? parsed.data : undefined;
}

/** A card stops checking on its own after this long; a build has a 6-minute deadline. */
const CARD_WATCH_MS = 8 * 60_000;

/**
 * In the chat (and on a call): the gadget being made, then Play. It checks on its own while the gadget
 * is being made; one deleted since says so instead of spinning.
 */
export function GadgetToolCard({ result, loading }: { result: unknown; loading: boolean }) {
  const first = gadgetFromResult(result);
  const { api, open: openDetail } = useWorkspace();
  const [retrying, setRetrying] = useState(false);
  const call = useCallControls();
  const [live, setLive] = useState<GadgetView>();
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(false);
  const id = first?.id;
  const status = live?.status ?? first?.status;
  useEffect(() => {
    if (!id || status !== "building" || gone) return;
    const started = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const check = () => {
      if (Date.now() - started > CARD_WATCH_MS) {
        clearInterval(timer);
        return;
      }
      api.request<GadgetView>(`/api/gadgets/${id}`).then(setLive, (e: unknown) => {
        if (e instanceof Error && /deleted/i.test(e.message)) setGone(true);
      });
    };
    check();
    timer = setInterval(check, 3000);
    return () => clearInterval(timer);
  }, [api, id, status, gone]);
  if (loading)
    return <ActivityIndicator color={colors.blueDark} style={{ alignSelf: "flex-start" }} />;
  if (!first) return null;
  const g =
    live ??
    ({
      ...first,
      ready: first.ready ?? first.status === "ready",
      version: 1,
      uses: first.uses ?? [],
      shared: false,
      updatedAt: "",
    } as GadgetView);
  const making = g.status === "building" && !gone;
  const playable = !gone && (g.ready || g.status === "ready");
  return (
    <Card style={{ gap: 12 }}>
      <View style={[s.row, { gap: 13 }]}>
        <Square
          id={`gadget-card-${g.id}`}
          color={g.color}
          emoji={g.emoji}
          dim={making && !g.ready}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.heading}>{making && !g.ready ? "Making your gadget…" : g.title}</Text>
          <Text role="status" style={s.small}>
            {gone
              ? "This gadget was deleted."
              : making
                ? `${g.stage ?? "Getting started"}${g.ready ? " · the last version still plays" : " · a minute or two"}`
                : g.status === "failed" && !g.ready
                  ? "Didn’t get made."
                  : "Gadget · ready to play"}
          </Text>
        </View>
        {making && <ActivityIndicator color={colors.blueDark} />}
      </View>
      {!!g.description && !making && !gone && <Text style={s.muted}>{g.description}</Text>}
      {playable && (
        <Button
          primary
          icon={Play}
          style={{ alignSelf: "flex-start" }}
          onPress={() => {
            unlockAudio();
            // Ending the call closes the call screen (and this card with it): the gadget opens on its own.
            if (call.phase === "on") {
              call.end();
              openDetail({ type: "gadget", id: g.id });
            } else setOpen(true);
          }}
        >
          {call.phase === "on" ? "End the call and play" : "Play"}
        </Button>
      )}
      {g.status === "failed" && !g.ready && !gone && !making && (
        <Button
          icon={Wand2}
          busy={retrying}
          style={{ alignSelf: "flex-start" }}
          onPress={() => {
            setRetrying(true);
            api
              .request<GadgetView>(`/api/gadgets/${g.id}/retry`, {})
              .then(
                (value) => {
                  setLive(value);
                  gadgetsChanged();
                },
                () => setOpen(true),
              )
              .finally(() => setRetrying(false));
          }}
        >
          Try again
        </Button>
      )}
      {open && <GadgetSheet id={g.id} onClose={() => setOpen(false)} />}
    </Card>
  );
}

/**
 * A share link opened by someone with Neddy (/?gadget=…): their own copy is added, then opened. The code
 * is kept for a day so a link opened while signed out still works after signing in.
 */
const PENDING_GADGET = "openmuse.pending-gadget";
if (typeof window !== "undefined" && typeof window.location !== "undefined") {
  try {
    const token = new URL(window.location.href).searchParams.get("gadget")?.trim();
    if (token && /^[\w-]{16,64}$/.test(token)) {
      window.localStorage?.setItem(PENDING_GADGET, JSON.stringify({ token, at: Date.now() }));
      const url = new URL(window.location.href);
      url.searchParams.delete("gadget");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // Private browsing: the link works while signed in.
  }
}
export function takeGadgetLink() {
  try {
    const saved = window.localStorage?.getItem(PENDING_GADGET);
    window.localStorage?.removeItem(PENDING_GADGET);
    const pending = saved ? (JSON.parse(saved) as { token?: string; at?: number }) : undefined;
    return pending?.token && Date.now() - (pending.at ?? 0) < 86_400_000 ? pending.token : "";
  } catch {
    return "";
  }
}
