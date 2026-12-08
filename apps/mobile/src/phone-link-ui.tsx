import qrcode from "qrcode-generator";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { agoWords } from "../../../packages/domain/src/location";
import { API_URL } from "./api";
import { HIDDEN } from "./job-working-ui";
import { Button, colors, ErrorNotice, s } from "./ui";
import { useWorkspace } from "./workspace";

/**
 * Linking a phone for the watch to talk through when there's no Wi-Fi (owner, 2026-12-08: "idiot-proof and seamless").
 * There's no Bluetooth pairing: Link this phone makes a one-time link (15 minutes, used once) that signs the Neddy watch
 * link app in to this account, and from then on the app and the watch find each other by themselves
 * (apps/server/src/phone-links.ts, docs/WATCH-BLUETOOTH-PLAN.md "Version 2"). On an Android phone the button opens the app
 * straight away; anywhere else a QR code is shown for the phone's camera.
 */
interface LinkedPhone {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}
const ANDROID_APP = "com.neatoventures.neddybridge";
const onAndroid = () =>
  Platform.OS === "android" ||
  (Platform.OS === "web" &&
    typeof navigator !== "undefined" &&
    /Android/i.test(navigator.userAgent));
const apiHost = () => {
  try {
    return new URL(API_URL).host;
  } catch {
    return "";
  }
};
/** The page a phone opens (also the QR's address): it offers the app, or its download first. The code stays after the #. */
const helperPage = (code: string, tried = false) => {
  const origin =
    Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : API_URL;
  return `${origin}/watch-link.html${tried ? "?tried=1" : ""}#c=${encodeURIComponent(code)}&s=${encodeURIComponent(apiHost())}`;
};
/** Opens the app on Android; without it, Chrome goes to the helper page (which offers the download). */
const appLink = (code: string) =>
  Platform.OS === "android"
    ? `neddylink://claim?c=${encodeURIComponent(code)}&s=${encodeURIComponent(apiHost())}`
    : `intent://claim?c=${encodeURIComponent(code)}&s=${encodeURIComponent(apiHost())}#Intent;scheme=neddylink;package=${ANDROID_APP};S.browser_fallback_url=${encodeURIComponent(helperPage(code, true))};end`;

/** A QR code drawn as one SVG path (dark squares on white, with the quiet margin scanners need). */
function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const path = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { d, box: n + 8 };
  }, [text]);
  return (
    <View
      accessible
      role="img"
      aria-label="QR code for linking your phone"
      style={{ width: size, height: size, backgroundColor: "#fff", borderRadius: 8 }}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${path.box} ${path.box}`}>
        <Rect x={0} y={0} width={path.box} height={path.box} fill="#fff" />
        <Path d={path.d} fill="#000" />
      </Svg>
    </View>
  );
}

const linkedWords = (phone: LinkedPhone) =>
  `Linked ${agoWords(Date.now() - Date.parse(phone.createdAt))}`;
const onIphone = () =>
  Platform.OS === "ios" ||
  (Platform.OS === "web" &&
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod/i.test(navigator.userAgent));

export function PhoneLink() {
  const { api } = useWorkspace();
  const [phones, setPhones] = useState<LinkedPhone[]>();
  const [code, setCode] = useState<{ code: string; until: number; had: string[] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [news, setNews] = useState("");
  const [removing, setRemoving] = useState("");
  // Just linked: the button that makes a new link is off for a moment (in place, so nothing moves), so a second tap meant for Open does nothing.
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), 2000);
    return () => clearTimeout(timer);
  }, [settling]);
  const load = useCallback(
    () =>
      api.request<{ phones: LinkedPhone[] }>("/api/phone-links").then(
        (answer) => {
          setPhones(answer.phones);
          return answer.phones;
        },
        () => undefined,
      ),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // While a link is showing: notice the phone that used it, and take the link away once it has run out.
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => {
      if (Date.now() > code.until) {
        setCode(undefined);
        setNews("");
        setError("That link ran out after 15 minutes. Make a new one with the button above.");
        return;
      }
      void load().then((list) => {
        const fresh = list?.find((p) => !code.had.includes(p.id));
        if (!fresh) return;
        setCode(undefined);
        setSettling(true);
        setError("");
        setNews(
          `Linked “${fresh.name}”. When the watch has no Wi-Fi, it talks through that phone by itself.`,
        );
      });
    }, 4000);
    return () => clearInterval(timer);
  }, [code, load]);

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNews("");
    try {
      const made = await api.request<{ code: string; expiresAt: string }>("/api/phone-links", {});
      setCode({
        code: made.code,
        until: Date.parse(made.expiresAt),
        had: (phones ?? []).map((p) => p.id),
      });
    } catch (e) {
      setError(
        e instanceof Error && e.message
          ? e.message
          : "Couldn’t make a link just now. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const openApp = (link: string) => {
    if (Platform.OS === "web" && typeof window !== "undefined") window.location.href = link;
    else Linking.openURL(link).catch(() => Linking.openURL(helperPage(code?.code ?? "", true)));
  };
  const remove = async (phone: LinkedPhone) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.request(`/api/phone-links/${phone.id}/remove`, {});
      setRemoving("");
      setNews(`“${phone.name}” is unlinked. The watch can’t talk through it any more.`);
      await load();
    } catch (e) {
      setError(
        e instanceof Error && e.message
          ? e.message
          : "Couldn’t unlink it just now. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const android = onAndroid();

  return (
    <View
      style={{
        gap: 8,
        borderTopWidth: 1,
        borderTopColor: colors.line,
        paddingTop: 12,
        marginTop: 4,
      }}
    >
      <Text style={[s.text, { fontWeight: "600" }]}>Talk through your phone</Text>
      {!phones?.length && !code ? (
        <Text style={s.muted}>
          With the Neddy watch link app on an Android phone, the watch talks to Neddy through the
          phone when there’s no Wi-Fi. There’s no Bluetooth pairing and no code to type: link the
          phone once, and the watch and phone find each other by themselves.
        </Text>
      ) : (
        <Text style={s.muted}>
          When there’s no Wi-Fi, the watch talks to Neddy through a linked phone.
        </Text>
      )}
      {!!phones?.length && (
        <View style={{ gap: 6 }}>
          {phones.map((phone) =>
            removing === phone.id ? (
              <View key={phone.id} style={{ gap: 6 }}>
                <Text role="alert" style={s.muted}>
                  {`Unlink “${phone.name}”? The watch stops talking through it. You can link it again any time.`}
                </Text>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Button busy={busy} danger onPress={() => void remove(phone)}>
                    Yes, unlink it
                  </Button>
                  <Button onPress={() => setRemoving("")}>Keep it</Button>
                </View>
              </View>
            ) : (
              <View key={phone.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.text}>{phone.name}</Text>
                  <Text style={s.small}>{linkedWords(phone)}</Text>
                </View>
                <Button
                  accessibilityLabel={`Unlink ${phone.name}`}
                  onPress={() => setRemoving(phone.id)}
                >
                  Unlink
                </Button>
              </View>
            ),
          )}
        </View>
      )}
      <View
        style={
          phones?.length
            ? {
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: colors.line,
                paddingTop: 10,
                marginTop: 4,
              }
            : { gap: 8 }
        }
      >
        {onIphone() && (
          <Text style={s.muted}>
            This needs an Android phone; iPhone isn’t supported yet. Open Neddy on the Android phone
            and tap Link this phone, or on a computer tap Link a phone.
          </Text>
        )}
        {onIphone() && !code ? null : !code ? (
          <View style={{ alignSelf: "flex-start" }}>
            <Button
              busy={busy}
              disabled={settling}
              primary={!phones?.length}
              onPress={() => void make()}
            >
              {android ? "Link this phone" : phones?.length ? "Link another phone" : "Link a phone"}
            </Button>
          </View>
        ) : android ? (
          <View style={{ gap: 8 }}>
            <Text style={s.muted}>
              Tap the button below. The Neddy watch link app opens and links itself. If you don’t
              have it yet, the download page opens instead: install it, then tap Open the watch link
              app there.
            </Text>
            <View style={{ alignSelf: "flex-start" }}>
              <Button primary onPress={() => openApp(appLink(code.code))}>
                Open the watch link app
              </Button>
            </View>
            <Text style={s.small}>
              This link works once, for 15 minutes. This card will say when it’s linked.
            </Text>
            <View style={{ alignSelf: "flex-start" }}>
              <Button onPress={() => setCode(undefined)}>Cancel</Button>
            </View>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            <Text style={s.muted}>
              On your Android phone, point the camera at this code and open the page it shows. It
              offers the Neddy watch link app (or its download) and links it to your account.
            </Text>
            <QrCode text={helperPage(code.code)} />
            <Text style={s.small}>
              This code works once, for 15 minutes. This card will say when it’s linked.
            </Text>
            <View style={{ alignSelf: "flex-start" }}>
              <Button onPress={() => setCode(undefined)}>Cancel</Button>
            </View>
          </View>
        )}
      </View>
      <ErrorNotice error={error} />
      <View>
        <Text role="status" style={news ? [s.muted, { color: colors.greenText }] : HIDDEN}>
          {news}
        </Text>
      </View>
    </View>
  );
}
