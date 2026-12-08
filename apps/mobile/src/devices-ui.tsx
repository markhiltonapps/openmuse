import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { agoWords } from "../../../packages/domain/src/location";
import { HIDDEN } from "./job-working-ui";
import { PhoneLink } from "./phone-link-ui";
import { Button, Card, CheckRow, colors, ErrorNotice, Field, SectionHeading, s } from "./ui";
import { useWorkspace } from "./workspace";

/**
 * Small Neddy devices (a watch-style board you hold a button on to talk). A device with no
 * keyboard shows a six-digit code; typing it here pairs it to this account. Each can be renamed,
 * and removing one turns it off for good. Early testing: shown for the admin and for anyone who
 * has a device; everyone else pairs by saying it.
 */
interface DeviceView {
  id: string;
  name: string;
  model: string;
  createdAt: string;
  lastSeenAt?: string;
  firmware?: string;
  connected: boolean;
  /** The Wi-Fi names the watch last reported (null: it hasn't, so its software can't take one from here). */
  wifi?: { networks: string[]; inUse: string | null } | null;
}
type WifiChange =
  | { status: "saved"; networks: string[]; inUse: string | null }
  | { status: "offline" | "no_answer" | "refused" | "not_found" };
/** The watch keeps this many; one more replaces the one it used longest ago. */
const WIFI_KEPT = 5;
const bytes = (text: string) => new TextEncoder().encode(text).length;
interface DevicesView {
  talkReady: boolean;
  visible: boolean;
  devices: DeviceView[];
}

/** What a Wi-Fi change came to, in words (good: it happened). */
function wifiWords(device: DeviceView, answer: WifiChange, name: string, adding: boolean) {
  if (answer.status === "saved")
    return {
      good: true,
      text: adding
        ? `Saved on ${device.name}. It joins “${name}” by itself when it’s nearby. It can’t check the password until then.`
        : `${device.name} forgot “${name}”.`,
    };
  const text =
    answer.status === "offline"
      ? `${device.name} isn’t connected right now. Press either button on it to wake it, wait until this card says Connected now, then try again.`
      : answer.status === "refused" && adding
        ? `${device.name} couldn’t save that. A Wi-Fi name is up to 32 characters, and its password 8 to 63 (or none for an open Wi-Fi).`
        : answer.status === "refused" || answer.status === "not_found"
          ? `${device.name} doesn’t have “${name}” saved any more.`
          : `${device.name} didn’t answer, so it may not have ${adding ? "saved" : "forgotten"} it. Try again in a moment.`;
  return { good: false, text };
}

/** The Wi-Fi a watch has saved, and adding one (a phone's hotspot, before leaving home) or removing one. */
function WatchWifi({
  device,
  onChanged,
}: {
  device: DeviceView;
  onChanged: () => Promise<unknown>;
}) {
  const { api } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState("");
  const [note, setNote] = useState<{ good: boolean; text: string }>();
  const wifi = device.wifi;

  const nameOk = name.trim().length > 0 && bytes(name) <= 32;
  const passLength = bytes(password);
  const passOk = passLength === 0 || (passLength >= 8 && passLength <= 63);
  const send = async (path: string, body: Record<string, string>, label: string, add: boolean) => {
    if (busy) return;
    setBusy(true);
    setNote(undefined);
    try {
      const answer = await api.request<WifiChange>(path, body);
      setNote(wifiWords(device, answer, label, add));
      if (answer.status !== "saved") setRemoving("");
      if (answer.status === "refused" || answer.status === "not_found") await onChanged();
      if (answer.status === "saved") {
        if (add) {
          setAdding(false);
          setName("");
          setPassword("");
          setShow(false);
        }
        setRemoving("");
        await onChanged();
      }
    } catch (e) {
      setNote({
        good: false,
        text:
          e instanceof Error && e.message
            ? e.message
            : "Couldn’t do that just now. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    nameOk && passOk
      ? send(`/api/devices/${device.id}/wifi`, { name, password }, name, true)
      : undefined;
  return (
    <View
      style={{
        gap: 6,
        marginTop: 8,
        borderTopWidth: 1,
        borderTopColor: colors.line,
        paddingTop: 10,
      }}
    >
      <Text style={s.label}>Wi-Fi on the watch</Text>
      {!wifi && !device.connected ? (
        <Text style={s.muted}>Wake the watch (press either button) to see its Wi-Fi here.</Text>
      ) : !wifi ? (
        <Text style={s.muted}>
          To add a Wi-Fi from here, the watch needs its latest software. Until then, add one on the
          watch itself: press its big button (PWR on the 2.06), tap Info, swipe up twice to Wi-Fi
          and tap Add Wi-Fi.
        </Text>
      ) : (
        <>
          {wifi.networks.length === 0 && <Text style={s.muted}>None saved on the watch.</Text>}
          {wifi.networks.map((net) =>
            removing === net ? (
              <View key={net} style={{ gap: 6 }}>
                <Text role="alert" style={s.muted}>
                  {wifi.networks.length === 1
                    ? `Forget “${net}” on ${device.name}? It’s the only Wi-Fi it has saved. Add the new one here first, or once it leaves this one it can’t reach Neddy until you add one on the watch itself (Info, then Wi-Fi).`
                    : `Forget “${net}” on ${device.name}? It won’t join it any more${net === wifi.inUse ? " once it leaves it" : ""}.`}
                </Text>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Button
                    busy={busy}
                    danger
                    onPress={() =>
                      void send(`/api/devices/${device.id}/wifi/remove`, { name: net }, net, false)
                    }
                  >
                    Yes, forget it
                  </Button>
                  <Button onPress={() => setRemoving("")}>Keep it</Button>
                </View>
              </View>
            ) : (
              <View key={net} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.text}>{net}</Text>
                  {net === wifi.inUse && device.connected && (
                    <Text style={[s.small, { color: colors.greenText }]}>In use now</Text>
                  )}
                </View>
                <View>
                  <Button
                    disabled={!device.connected}
                    accessibilityLabel={`Forget ${net} on ${device.name}`}
                    onPress={() => setRemoving(net)}
                  >
                    Forget
                  </Button>
                </View>
              </View>
            ),
          )}
          {!device.connected && (
            <Text style={s.small}>
              {adding
                ? "The watch is asleep. Press either button on it to wake it, then save: what you typed stays here."
                : "This is the list the watch last sent. It has to be connected to add or forget one."}
            </Text>
          )}
          {adding ? (
            <View
              style={{
                gap: 8,
                marginTop: 4,
                borderTopWidth: 1,
                borderTopColor: colors.line,
                paddingTop: 10,
              }}
            >
              <Text style={[s.text, { fontWeight: "600" }]}>Add a Wi-Fi</Text>
              <Field
                label="Wi-Fi name"
                value={name}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                maxLength={32}
                onChangeText={setName}
                onSubmitEditing={() => void save()}
              />
              <Field
                label="Password (leave empty for an open Wi-Fi)"
                value={password}
                secureTextEntry={!show}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                maxLength={63}
                onChangeText={setPassword}
                onSubmitEditing={() => void save()}
              />
              <CheckRow label="Show password" checked={show} onPress={() => setShow(!show)} />
              <Text style={s.muted}>
                Type the name exactly as your phone or router shows it: capitals and spaces count.
                The watch only uses 2.4 GHz Wi-Fi, so set a hotspot to 2.4 GHz (iPhone: Maximize
                Compatibility). Check the password before you leave: if the watch can’t join, it can
                only be fixed from here once it’s back on another Wi-Fi.
              </Text>
              {name.trim().length > 0 && !nameOk && (
                <Text style={s.muted}>
                  That name is too long for the watch (accented letters and emoji count as more than
                  one).
                </Text>
              )}
              {nameOk && name !== name.trim() && (
                <Text style={s.muted}>
                  The name starts or ends with a space. Check that’s how your phone shows it.
                </Text>
              )}
              {password.length > 0 && !passOk && (
                <Text style={s.muted}>A Wi-Fi password is 8 to 63 characters.</Text>
              )}
              {wifi.networks.length >= WIFI_KEPT && !wifi.networks.includes(name) && (
                <Text style={s.muted}>
                  {`${device.name} keeps five. Saving another replaces the one it used longest ago.`}
                </Text>
              )}
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                <Button
                  busy={busy}
                  primary
                  disabled={!nameOk || !passOk}
                  onPress={() => void save()}
                >
                  Save to the watch
                </Button>
                <Button
                  onPress={() => {
                    setAdding(false);
                    setPassword("");
                    setShow(false);
                  }}
                >
                  Cancel
                </Button>
              </View>
            </View>
          ) : (
            <View style={{ alignSelf: "flex-start" }}>
              <Button
                disabled={!device.connected}
                accessibilityLabel={`Add a Wi-Fi to ${device.name}`}
                onPress={() => {
                  setAdding(true);
                  setNote(undefined);
                }}
              >
                Add a Wi-Fi
              </Button>
            </View>
          )}
        </>
      )}
      <View>
        <Text
          role="status"
          style={note ? [s.muted, { color: note.good ? colors.greenText : colors.danger }] : HIDDEN}
        >
          {note?.text ?? ""}
        </Text>
      </View>
    </View>
  );
}

const seenWords = (device: DeviceView) =>
  device.connected
    ? "Connected now"
    : device.lastSeenAt
      ? `Last connected ${agoWords(Date.now() - Date.parse(device.lastSeenAt))}`
      : "Hasn’t connected yet";
/** "482913" shown as "482 913". */
const grouped = (digits: string) =>
  digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;

export function DevicesCard() {
  const { api } = useWorkspace();
  const [view, setView] = useState<DevicesView>();
  // Once shown, it stays: removing your last device must not take its own confirmation with it.
  const [seen, setSeen] = useState(false);
  const [digits, setDigits] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [news, setNews] = useState("");
  const [removing, setRemoving] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const inFlight = useRef(false);
  const load = useCallback(
    () => api.request<DevicesView>("/api/devices").then(setView, () => undefined),
    [api],
  );
  useEffect(() => {
    void load();
    // A device that was just paired connects soon after; keep the list fresh.
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (view?.visible) setSeen(true);
  }, [view?.visible]);
  if (!view || !(view.visible || seen)) return null;
  const run = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setNews("");
    try {
      await work();
    } catch (e) {
      setError(
        e instanceof Error && e.message
          ? e.message
          : "Couldn’t do that just now. Please try again.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const ready = digits.length === 6;
  const pair = () =>
    ready
      ? run(async () => {
          const made = await api.request<DeviceView>("/api/devices/pair", {
            code: digits,
            ...(name.trim() ? { name: name.trim() } : {}),
          });
          setDigits("");
          setName("");
          setNews(
            view.talkReady
              ? `Paired as “${made.name}”. The device should let you know it’s ready in a little while. Hold its button to talk.`
              : `Paired as “${made.name}”, but talking with devices isn’t switched on yet, so it can’t answer for now. Ask whoever looks after Neddy to turn it on.`,
          );
          await load();
        })
      : undefined;
  const rename = () =>
    run(async () => {
      if (!renaming?.name.trim()) return;
      await api.request(`/api/devices/${renaming.id}/rename`, { name: renaming.name.trim() });
      setNews("Renamed.");
      setRenaming(undefined);
      await load();
    });
  const remove = (device: DeviceView) =>
    run(async () => {
      await api.request(`/api/devices/${device.id}/remove`, {});
      setRemoving("");
      setNews(`“${device.name}” is removed. To use it again, pair it again.`);
      await load();
    });
  return (
    <Card style={{ gap: 10 }}>
      <SectionHeading title="Your devices" />
      <Text style={s.muted}>
        Pair a small Neddy device and hold its button to talk. It uses your call minutes, like a
        call from your phone. Early testing: the device software isn’t released yet, so this is for
        people helping us try it.
      </Text>
      {!view.talkReady && (
        <Text style={[s.muted, { color: colors.danger, fontWeight: "600" }]}>
          Talking with devices isn’t switched on yet, so a paired device can’t answer for now. Ask
          whoever looks after Neddy to turn on Neddy’s own voice.
        </Text>
      )}
      {view.devices.map((device) => (
        <View
          key={device.id}
          style={{
            gap: 6,
            borderTopWidth: 1,
            borderTopColor: colors.line,
            paddingTop: 12,
            marginTop: 4,
          }}
        >
          {renaming?.id !== device.id && (
            <Text style={[s.text, { fontWeight: "600" }]}>{device.name}</Text>
          )}
          <Text style={[s.muted, device.connected ? { color: colors.greenText } : undefined]}>
            {seenWords(device)}
          </Text>
          {(device.model || device.firmware) && (
            <Text style={s.small}>
              {[device.model, device.firmware ? `software ${device.firmware}` : ""]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          )}
          {renaming?.id === device.id ? (
            <View style={{ gap: 8 }}>
              <Field
                label="Device name"
                value={renaming.name}
                maxLength={40}
                onChangeText={(text) => setRenaming({ id: device.id, name: text })}
                onSubmitEditing={() => void rename()}
              />
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button busy={busy} disabled={!renaming.name.trim()} onPress={() => void rename()}>
                  Save name
                </Button>
                <Button onPress={() => setRenaming(undefined)}>Cancel</Button>
              </View>
            </View>
          ) : removing === device.id ? (
            <View style={{ gap: 6 }}>
              <Text role="alert" style={s.muted}>
                {`Remove “${device.name}” for good? It stops working at once and has to be paired again.`}
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button busy={busy} danger onPress={() => void remove(device)}>
                  Yes, remove it
                </Button>
                <Button onPress={() => setRemoving("")}>Keep it</Button>
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Button
                accessibilityLabel={`Rename ${device.name}`}
                onPress={() => setRenaming({ id: device.id, name: device.name })}
              >
                Rename
              </Button>
              <Button
                accessibilityLabel={`Remove ${device.name}`}
                onPress={() => setRemoving(device.id)}
              >
                Remove
              </Button>
            </View>
          )}
          <WatchWifi device={device} onChanged={load} />
        </View>
      ))}
      {view.devices.length > 0 && <PhoneLink />}
      <View
        style={{
          gap: 8,
          borderTopWidth: 1,
          borderTopColor: colors.line,
          paddingTop: 12,
          marginTop: 4,
        }}
      >
        <Text style={[s.text, { fontWeight: "600" }]}>Pair a device</Text>
        <Text style={s.muted}>
          Turn the device on and connect it to Wi-Fi. It shows a six-digit code for ten minutes;
          type it here, or say “pair my device” and read out the digits.
        </Text>
        <Field
          label="Code on the device"
          value={grouped(digits)}
          keyboardType="number-pad"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={14}
          placeholder="482 913"
          onChangeText={(text) => {
            setDigits(text.replace(/\D/g, "").slice(0, 6));
            setError("");
          }}
          onSubmitEditing={() => void pair()}
        />
        <Field
          label="Name it (optional, “My device” if you skip this)"
          value={name}
          maxLength={40}
          placeholder="Desk"
          onChangeText={setName}
          onSubmitEditing={() => void pair()}
        />
        <View style={{ alignSelf: "flex-start" }}>
          <Button busy={busy} primary disabled={!ready} onPress={() => void pair()}>
            Pair device
          </Button>
        </View>
        {digits.length > 0 && !ready && (
          <Text style={s.muted}>A code is six digits. Keep typing.</Text>
        )}
      </View>
      <ErrorNotice error={error} />
      <View>
        <Text role="status" style={news ? [s.muted, { color: colors.greenText }] : HIDDEN}>
          {news}
        </Text>
      </View>
    </Card>
  );
}
