import { Check, type LucideIcon, Plus, X } from "lucide-react-native";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import { useAgentWorkspace } from "./agent-workspace";
import { type Column, DataTable, Segmented } from "./charts";
import { Emoji } from "./emoji";
import { FINE, SwitchRow } from "./heads-ups-ui";
import {
  COMMITMENT_EMOJI,
  type Commitment,
  commitmentStatus,
  localWhen,
  plansChanged,
  type Reminder,
  splitCommitments,
  whenLine,
} from "./plans";
import { hideTip, tipProps } from "./tips";
import { Button, colors, ErrorNotice, InfoTip, Sheet, s } from "./ui";
import { useWorkspace } from "./workspace";

/**
 * The full lists behind the Feed's day card: every plan and booking being kept track of (coming up
 * and finished), and every reminder (coming up and sent this week).
 */

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "Every weekday, next Thu, Dec 10", "Once, Sat, Dec 12", "Rang Thu, Dec 10" or "Paused" (the time has its own column). */
const alarmWhen = (alarm: { on: boolean; repeats: string; next?: string; rang?: string }) => {
  if (!alarm.on) return alarm.rang ? `Done, ${alarm.rang}` : "Paused";
  const day = (alarm.next ?? "")
    .replace(/, \d{1,2}:\d{2}\s?[AP]M$/, "")
    .replace(/ (\d{1,2})$/, "\u00a0$1");
  return alarm.repeats === "once" ? `Once, ${day}` : `${cap(alarm.repeats)}, next ${day}`;
};
const numbers = { fontVariant: ["tabular-nums" as const] };
const cellText = [s.text, { fontSize: 14, lineHeight: 20 }];
/** The muted line under a cell, as DataTable draws a folded column. */
const underText = [s.small, numbers, { fontSize: 12, lineHeight: 17, color: colors.mutedStrong }];
/** Below this table width, When (and Where) join What in a line under the title, as DataTable folds. */
const NARROW = 360;
/** From this width, Where has a column of its own. */
const WIDE = 560;
/**
 * Moves keyboard and screen reader focus to a control, when it's on the screen. The row button that
 * had focus is gone without a blur, so its tip is put away first.
 */
const focusOn = (node: unknown) => {
  hideTip();
  (node as { focus?: () => void } | null)?.focus?.();
};

const KIND_NAME: Record<Commitment["kind"], string> = {
  reservation: "Reservation",
  delivery: "Delivery",
  trip: "Trip",
  appointment: "Appointment",
  bill: "Bill",
  event: "Event",
  promise: "To do",
  waiting: "Waiting on",
  other: "Plan",
};

/** A 44px icon button in a table row, with a smaller circle drawn inside; its tip says what it does. */
function RowAction({
  icon: Icon,
  label,
  tip,
  busy,
  onPress,
}: {
  icon: LucideIcon;
  /** For a screen reader, with what it acts on: "Mark done: Dinner at Nobu". */
  label: string;
  /** Short, on hover or press and hold: "Mark done". */
  tip: string;
  busy?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...tipProps(tip)}
      aria-disabled={busy}
      disabled={busy}
      onPress={onPress}
      style={{
        width: 44,
        height: 44,
        marginVertical: -8,
        alignItems: "center",
        justifyContent: "center",
        opacity: busy ? 0.5 : 1,
      }}
    >
      {({ pressed }) => (
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.line : colors.subtle,
          }}
        >
          <Icon size={16} strokeWidth={2} color={colors.text} />
        </View>
      )}
    </Pressable>
  );
}

/** The day on one line and the time under it, in the person's time zone. */
function WhenCell({
  at,
  timeZone,
  dateOnly,
}: {
  at?: string;
  timeZone?: string;
  dateOnly?: boolean;
}) {
  const when = localWhen(at, timeZone);
  if (!when) return <Text style={[cellText, { color: colors.mutedStrong }]}>No date yet</Text>;
  return (
    <View>
      <Text style={[cellText, numbers]}>{when.day}</Text>
      {!dateOnly && (
        <Text style={[s.small, numbers, { color: colors.mutedStrong, fontSize: 12 }]}>
          {when.time}
        </Text>
      )}
    </View>
  );
}

/**
 * A line that says what just happened, since a toast can't be seen over a sheet. It stays mounted
 * so a screen reader hears each change; while empty it takes back the gap above it.
 */
function StatusLine({
  text,
  textRef,
  children,
}: {
  text: string;
  /** So focus can land here when the row that had it is gone. */
  textRef?: RefObject<Text | null>;
  children?: ReactNode;
}) {
  return (
    <View style={[s.row, { gap: 12, flexWrap: "wrap" }, !text && { marginTop: -16 }]}>
      <Text
        ref={textRef}
        role="status"
        aria-live="polite"
        // Focusable from code only, not a Tab stop.
        {...({ tabIndex: -1 } as object)}
        style={[s.text, { flexShrink: 1, fontSize: 14, lineHeight: 20 }]}
      >
        {text}
      </Text>
      {children}
    </View>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return (
    <Text role="heading" aria-level={3} style={s.heading}>
      {children}
    </Text>
  );
}

interface SpeaksFirstState {
  on: boolean;
  dailyLimit: number;
  dailyCheck: boolean;
  areas: { id: string; name: string; paused: boolean; until?: string; because?: "feedback" }[];
}
const LIMITS = ["3", "5", "8", "12"];
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** A group's name, tied to its controls for a screen reader (as Heads-ups' settings do). */
const groupLabel = (title: string, id: string) => (
  <Text nativeID={id} accessibilityRole="header" style={[s.text, { fontWeight: "600" }]}>
    {title}
  </Text>
);

/**
 * When the agent speaks first (owner, 2026-11-24): the main switch, the daily check, the daily
 * limit and each kind of notice (switch one off to pause it for 30 days). Everything here can also
 * be said ("fewer notices like that", "turn bills back on"). While a change saves, the controls dim
 * and the line under them says so; a failure is said in that same line, next to the tap.
 */
function SpeaksFirst({ agent }: { agent: string }) {
  const { api } = useWorkspace();
  const [state, setState] = useState<SpeaksFirstState>();
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    api.request<SpeaksFirstState>("/api/proactive").then(setState, (e) => setLoadError(message(e)));
  }, [api]);
  async function change(body: Record<string, unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    setSaid("Saving…");
    try {
      setState(await api.request<SpeaksFirstState>("/api/proactive", body));
      setSaid(done);
    } catch (e) {
      setSaid(`Couldn’t save that (${message(e)}). Try again.`);
    } finally {
      setBusy(false);
    }
  }
  const limits =
    state && !LIMITS.includes(String(state.dailyLimit))
      ? [...LIMITS, String(state.dailyLimit)].sort((a, b) => Number(a) - Number(b))
      : LIMITS;
  return (
    <View
      style={{
        gap: 6,
        marginTop: 8,
        paddingTop: 16,
        borderTopWidth: 1,
        borderTopColor: colors.line,
      }}
    >
      <SubHeading>When {agent} speaks first</SubHeading>
      <Text style={FINE}>
        Notices under Recent on Home, and on your phone if notifications are on: before what’s
        tracked here is due, and the day after something you’re waiting on was expected. {agent}{" "}
        only suggests. Nothing is sent or booked because of a notice, and {agent} never messages you
        just to get you to open the app.
      </Text>
      <ErrorNotice error={loadError} />
      {!state ? (
        !loadError && <ActivityIndicator color={colors.blueDark} style={{ padding: 16 }} />
      ) : (
        <View aria-busy={busy} style={{ gap: 14, opacity: busy ? 0.5 : 1 }}>
          <SwitchRow
            label={`Let ${agent} speak first`}
            detail={
              state.on
                ? "Calendar heads-ups too. Off means none of these."
                : "Off: none of these, calendar heads-ups included. Your other choices are kept."
            }
            checked={state.on}
            onPress={() =>
              void change(
                { on: !state.on },
                state.on ? `${agent} won’t speak first now.` : `${agent} will speak first again.`,
              )
            }
          />
          {state.on && (
            <>
              <SwitchRow
                label="Daily check"
                detail="One short look each morning for anything else worth a word. It adds 3 notices at most, and most days none."
                checked={state.dailyCheck}
                onPress={() =>
                  void change(
                    { dailyCheck: !state.dailyCheck },
                    state.dailyCheck ? "Daily check: off." : "Daily check: on.",
                  )
                }
              />
              <View style={{ gap: 8 }}>
                {groupLabel("Most notices a day", "speaks-first-limit")}
                <View role="group" aria-labelledby="speaks-first-limit">
                  <Segmented
                    label="Most notices a day"
                    value={String(state.dailyLimit)}
                    options={limits.map((id) => ({ id, label: id }))}
                    onChange={(id) =>
                      void change({ dailyLimit: Number(id) }, `Up to ${id} notices a day.`)
                    }
                  />
                </View>
                <Text style={FINE}>
                  Time to head to the airport comes even in quiet hours or past the limit. Right
                  after a notice you can say “that wasn’t useful” or “I wish you’d told me that.”
                </Text>
              </View>
              <View style={{ gap: 2 }}>
                {groupLabel("Kinds of notice", "speaks-first-kinds")}
                <View role="group" aria-labelledby="speaks-first-kinds">
                  {state.areas.map((area) => (
                    <SwitchRow
                      key={area.id}
                      label={area.name}
                      detail={
                        area.id === "weekly"
                          ? area.paused
                            ? "Off until you turn it back on."
                            : `${agent}’s one regular note: Sunday evening, what it did that week, only when it did something.`
                          : !area.paused
                            ? undefined
                            : area.until
                              ? `Paused until ${shortDate(area.until)}.`
                              : "Paused because you asked for fewer."
                      }
                      checked={!area.paused}
                      onPress={() =>
                        void change(
                          area.paused ? { resume: area.id } : { pause: area.id },
                          area.paused
                            ? `${area.name}: back on.`
                            : area.id === "weekly"
                              ? `${area.name}: off.`
                              : `${area.name}: paused for 30 days.`,
                        )
                      }
                    />
                  ))}
                </View>
              </View>
            </>
          )}
        </View>
      )}
      <StatusLine text={said} />
    </View>
  );
}

/** Every plan and booking being kept track of: coming up, and done or cancelled this month. */
export function CommitmentsSheet({ tab: first = "upcoming" }: { tab?: "upcoming" | "past" }) {
  const { api, close, ask } = useWorkspace();
  const { data } = useAgentWorkspace();
  const agent = data?.identity.name || "your agent";
  const [tab, setTab] = useState(first);
  const [items, setItems] = useState<Commitment[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [done, setDone] = useState("");
  const [undo, setUndo] = useState<Commitment>();
  const [width, setWidth] = useState(0);
  // The row that had focus goes away, so focus moves to Undo (or, after Undo, to what happened).
  const [focusTo, setFocusTo] = useState<"undo" | "status">();
  const undoRef = useRef<View>(null);
  const statusRef = useRef<Text>(null);
  useEffect(() => {
    if (!focusTo) return;
    focusOn(focusTo === "undo" ? undoRef.current : statusRef.current);
    setFocusTo(undefined);
  }, [focusTo]);
  const load = useCallback(
    () =>
      api.request<{ commitments: Commitment[] }>("/api/commitments?all=1").then(
        (list) => setItems(list.commitments),
        (e) => setError(message(e)),
      ),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function change(item: Commitment, status: Commitment["status"]) {
    setBusy(item.id);
    setError("");
    let next: "undo" | "status" | undefined;
    try {
      await api.request(`/api/commitments/${item.id}`, { status });
      setDone(
        status === "done"
          ? `Marked “${item.title}” done.`
          : status === "cancelled"
            ? `Marked “${item.title}” cancelled.`
            : `“${item.title}” is back in Upcoming.`,
      );
      setUndo(status === "upcoming" ? undefined : item);
      await load();
      plansChanged();
      next = status === "upcoming" ? "status" : "undo";
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
      // With busy cleared in the same render, so Undo can take focus.
      if (next) setFocusTo(next);
    }
  }
  const { upcoming, past } = splitCommitments(items ?? []);
  const showingUpcoming = tab === "upcoming";
  const rows = showingUpcoming ? upcoming : past;
  const narrow = width < NARROW;
  const wide = width >= WIDE;
  /** Under the title: where it is, and when too on a narrow screen. */
  const under = (item: Commitment) =>
    wide
      ? ""
      : [narrow ? whenLine(item.at, item.timeZone, undefined, item.dateOnly) : "", item.where]
          .filter(Boolean)
          .join(" · ");
  const status: Column<Commitment> = {
    title: "Status",
    flex: 0,
    minWidth: 92,
    render: (item) => {
      const word = commitmentStatus(item);
      return (
        <Text
          style={[
            cellText,
            word === "Cancelled" && { color: colors.mutedStrong },
            (word === "Today" || word === "Just passed") && { fontWeight: "600" },
          ]}
        >
          {word}
        </Text>
      );
    },
  };
  const actions: Column<Commitment> = {
    title: "",
    align: "right",
    flex: 0,
    minWidth: 96,
    render: (item) => (
      <View style={[s.row, { gap: 8 }]}>
        <RowAction
          icon={Check}
          label={`Mark done: ${item.title}`}
          tip="Mark done"
          busy={busy === item.id}
          onPress={() => void change(item, "done")}
        />
        <RowAction
          icon={X}
          label={`Mark cancelled: ${item.title}`}
          tip="Mark cancelled"
          busy={busy === item.id}
          onPress={() => void change(item, "cancelled")}
        />
      </View>
    ),
  };
  const columns: Column<Commitment>[] = [
    // On a narrow screen When is the line under the title instead (with the emoji beside both,
    // which a folded column's line can't be).
    ...(narrow
      ? []
      : [
          {
            title: "When",
            flex: 0,
            minWidth: wide ? 132 : 96,
            render: (item: Commitment) => (
              <WhenCell at={item.at} timeZone={item.timeZone} dateOnly={item.dateOnly} />
            ),
          },
        ]),
    {
      title: "What",
      flex: wide ? 3 : 1,
      render: (item) => (
        <View style={[s.row, { gap: 8, alignItems: "flex-start" }]}>
          <View role="img" aria-label={KIND_NAME[item.kind] ?? "Plan"}>
            <Emoji char={COMMITMENT_EMOJI[item.kind] ?? "📌"} size={20} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={cellText}>{item.title}</Text>
            {!!under(item) && <Text style={underText}>{under(item)}</Text>}
          </View>
        </View>
      ),
    },
    ...(wide ? [{ title: "Where", flex: 2, render: (item: Commitment) => item.where ?? "" }] : []),
    // Upcoming's status is plain from its date, except on a wide screen.
    ...(wide || !showingUpcoming ? [status] : []),
    ...(showingUpcoming ? [actions] : []),
  ];
  return (
    <Sheet
      title="Plans & bookings"
      subtitle={`What ${agent} is keeping track of for you: bookings, trips, deliveries, bills, and things you said you’d do or are waiting on.`}
      onClose={close}
    >
      <View style={{ gap: 16 }}>
        <Segmented
          label="Show"
          value={tab}
          onChange={setTab}
          options={[
            { id: "upcoming", label: items ? `Upcoming (${upcoming.length})` : "Upcoming" },
            { id: "past", label: items ? `Past (${past.length})` : "Past" },
          ]}
        />
        <StatusLine text={done} textRef={statusRef}>
          {!!undo && (
            <Pressable
              ref={undoRef}
              accessibilityRole="button"
              accessibilityLabel={`Undo: put “${undo.title}” back in Upcoming`}
              aria-disabled={busy === undo.id}
              disabled={busy === undo.id}
              onPress={() => void change(undo, "upcoming")}
              style={({ pressed }) => [
                s.button,
                s.secondary,
                (pressed || busy === undo.id) && { opacity: 0.6 },
              ]}
            >
              <Text style={[s.buttonText, { color: colors.text }]}>Undo</Text>
            </Pressable>
          )}
        </StatusLine>
        <ErrorNotice error={error} />
        <View onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
          {!items || !width ? (
            !error && <ActivityIndicator color={colors.blueDark} style={{ padding: 24 }} />
          ) : (
            <DataTable
              label={showingUpcoming ? "Upcoming plans" : "Past plans"}
              columns={columns}
              rows={rows}
              rowKey={(item) => item.id}
              empty={
                showingUpcoming
                  ? `Nothing coming up. Tell ${agent} about a booking, a delivery, a bill, or something you’ll do by Friday, and it’ll show up here.`
                  : "Nothing finished yet. Plans you mark done or cancelled stay here for a month."
              }
            />
          )}
        </View>
        {showingUpcoming && items && (
          <Button
            icon={Plus}
            style={{ alignSelf: "flex-start" }}
            onPress={() => {
              close();
              ask("I’d like you to keep track of something I have coming up.");
            }}
          >
            Add a plan
          </Button>
        )}
        {!showingUpcoming && past.length > 0 && (
          <Text style={[s.small, { color: colors.mutedStrong, fontSize: 12 }]}>
            Plans you mark done or cancelled stay here for a month.
          </Text>
        )}
        {showingUpcoming && <SpeaksFirst agent={agent} />}
      </View>
    </Sheet>
  );
}

/** An alarm as the server lists it (alarms.ts): set and changed by talking to the agent. */
interface Alarm {
  id: string;
  time: string;
  repeats: string;
  label?: string;
  ring: "watch" | "phone";
  on: boolean;
  next?: string;
  /** A one-off whose time has come: the day. */
  rang?: string;
  /** A watch alarm: the watch has said it keeps it. */
  onWatch?: boolean;
  /** A watch alarm after the 10 soonest: the watch gets it once earlier ones pass. */
  heldBack?: boolean;
}

/** Every reminder: the ones coming up, and the ones that went off in the last 7 days. Alarms first. */
export function RemindersSheet() {
  const { api, close, ask } = useWorkspace();
  const { data } = useAgentWorkspace();
  const agent = data?.identity.name || "your agent";
  const [lists, setLists] = useState<{ upcoming: Reminder[]; sent: Reminder[] }>();
  const [alarms, setAlarms] = useState<Alarm[]>();
  const [undoAlarm, setUndoAlarm] = useState<Alarm>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [done, setDone] = useState("");
  // The cancelled row had focus; it moves to what happened.
  const [focusStatus, setFocusStatus] = useState(false);
  const statusRef = useRef<Text>(null);
  useEffect(() => {
    if (!focusStatus) return;
    focusOn(statusRef.current);
    setFocusStatus(false);
  }, [focusStatus]);
  const load = useCallback(
    () =>
      Promise.all([
        api.request<{ upcoming: Reminder[]; sent: Reminder[] }>("/api/reminders").then(
          (value) => setLists(value),
          (e) => setError(message(e)),
        ),
        api.request<{ alarms: Alarm[] }>("/api/alarms").then(
          (value) => setAlarms(value.alarms),
          () => setAlarms([]),
        ),
      ]),
    [api],
  );
  async function cancelAlarm(alarm: Alarm) {
    setBusy(alarm.id);
    setError("");
    try {
      await api.request(`/api/alarms/${alarm.id}/cancel`, {});
      setDone(`Cancelled the ${alarm.time} alarm.`);
      setUndoAlarm(alarm);
      await load();
      setFocusStatus(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  async function undoCancel() {
    const alarm = undoAlarm;
    if (!alarm) return;
    setUndoAlarm(undefined);
    try {
      await api.request(`/api/alarms/${alarm.id}/restore`, {});
      setDone(`The ${alarm.time} alarm is back.`);
      await load();
    } catch (e) {
      setError(message(e));
    }
  }
  const alarmColumns: Column<Alarm>[] = [
    {
      title: "Time",
      flex: 0,
      minWidth: 96,
      render: (alarm) => (
        <Text
          style={[
            cellText,
            numbers,
            { fontWeight: "600" },
            !alarm.on && { color: colors.mutedStrong, fontWeight: "400" },
          ]}
        >
          {alarm.time}
        </Text>
      ),
    },
    {
      title: "Alarm",
      flex: 1,
      render: (alarm) => (
        <View>
          <Text style={[cellText, !alarm.on && { color: colors.mutedStrong }]}>
            {alarm.label || "Alarm"}
          </Text>
          <Text style={underText}>{alarmWhen(alarm)}</Text>
          <Text
            style={[
              underText,
              alarm.ring === "watch" &&
                alarm.on &&
                !alarm.onWatch &&
                !alarm.heldBack && { color: colors.text, fontWeight: "600" },
            ]}
          >
            {alarm.ring === "phone"
              ? "Phone notification (doesn’t ring)"
              : !alarm.on
                ? "Watch alarm"
                : alarm.heldBack
                  ? "Waiting: the watch holds your 10 soonest alarms"
                  : alarm.onWatch
                    ? "On your watch"
                    : "Waiting for your watch: press one of its buttons"}
          </Text>
        </View>
      ),
    },
    {
      title: "",
      align: "right",
      flex: 0,
      minWidth: 44,
      render: (alarm) => (
        <RowAction
          icon={X}
          label={`Cancel the ${alarm.time} alarm`}
          tip="Cancel alarm"
          busy={busy === alarm.id}
          onPress={() => void cancelAlarm(alarm)}
        />
      ),
    },
  ];
  useEffect(() => {
    void load();
  }, [load]);
  async function cancel(reminder: Reminder) {
    setBusy(reminder.id);
    setError("");
    try {
      await api.request(`/api/reminders/${reminder.id}/cancel`, {});
      setDone(`Cancelled the reminder “${reminder.text}”.`);
      setUndoAlarm(undefined);
      await load();
      plansChanged();
      setFocusStatus(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  const when: Column<Reminder> = {
    title: "When",
    flex: 0,
    minWidth: 112,
    render: (reminder) => <WhenCell at={reminder.dueAt} timeZone={reminder.timeZone} />,
    // On a narrow screen, a line under the reminder instead.
    fold: (reminder) => whenLine(reminder.dueAt, reminder.timeZone),
  };
  const text: Column<Reminder> = {
    title: "Reminder",
    flex: 1,
    render: (reminder) => reminder.text,
  };
  const upcomingColumns: Column<Reminder>[] = [
    when,
    text,
    {
      title: "",
      align: "right",
      flex: 0,
      minWidth: 44,
      render: (reminder) => (
        <RowAction
          icon={X}
          label={`Cancel reminder: ${reminder.text}`}
          tip="Cancel reminder"
          busy={busy === reminder.id}
          onPress={() => void cancel(reminder)}
        />
      ),
    },
  ];
  return (
    <Sheet
      title="Reminders"
      subtitle="Your alarms, what you’ve asked to be reminded about, and reminders sent in the last 7 days."
      onClose={close}
    >
      <View style={{ gap: 16 }}>
        <StatusLine text={done} textRef={statusRef}>
          {!!undoAlarm && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Undo: bring back the ${undoAlarm.time} alarm`}
              onPress={() => void undoCancel()}
              style={({ pressed }) => [s.button, s.secondary, pressed && { opacity: 0.6 }]}
            >
              <Text style={[s.buttonText, { color: colors.text }]}>Undo</Text>
            </Pressable>
          )}
        </StatusLine>
        <ErrorNotice error={error} />
        {!lists ? (
          !error && <ActivityIndicator color={colors.blueDark} style={{ padding: 24 }} />
        ) : (
          <>
            <View style={[s.row, { gap: 6 }]}>
              <SubHeading>Alarms ({alarms?.length ?? 0})</SubHeading>
              <InfoTip
                term="Alarms"
                text={`An alarm on your Neddy watch really rings: tap to snooze 9 minutes, hold to stop. On a phone it’s only a notification, which won’t ring through silent mode. Ask ${agent} to set, change or pause one.`}
              />
            </View>
            <DataTable
              label="Alarms"
              columns={alarmColumns}
              rows={alarms ?? []}
              rowKey={(alarm) => alarm.id}
              empty={`No alarms. Ask ${agent}, like “Wake me up at 6:30 on weekdays.”`}
            />
            <Button
              icon={Plus}
              style={{ alignSelf: "flex-start" }}
              onPress={() => {
                close();
                ask("I’d like to set an alarm.");
              }}
            >
              Add an alarm
            </Button>
            <View style={{ marginTop: 8 }}>
              <SubHeading>Upcoming reminders ({lists.upcoming.length})</SubHeading>
            </View>
            <DataTable
              label="Upcoming reminders"
              columns={upcomingColumns}
              rows={lists.upcoming}
              rowKey={(reminder) => reminder.id}
              empty={`No reminders coming up. Ask ${agent} to remind you, like “Remind me to call Mom on Sunday at 5.”`}
            />
            <Button
              icon={Plus}
              style={{ alignSelf: "flex-start" }}
              onPress={() => {
                close();
                ask("I’d like to set a reminder.");
              }}
            >
              Add a reminder
            </Button>
            <View style={[s.row, { gap: 6, marginTop: 16 }]}>
              <SubHeading>Sent in the last 7 days ({lists.sent.length})</SubHeading>
              <InfoTip
                term="Sent reminders"
                text="Sent reminders stay here for 7 days, then clear away."
              />
            </View>
            <DataTable
              label="Sent reminders"
              columns={[when, text]}
              rows={lists.sent}
              rowKey={(reminder) => reminder.id}
              empty="None in the last 7 days. Reminders show up here after they go off."
            />
          </>
        )}
      </View>
    </Sheet>
  );
}
