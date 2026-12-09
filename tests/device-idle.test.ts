import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createStore } from "../apps/server/src/db.ts";
import { idleInfo, watchName, zoneOffsetMinutes } from "../apps/server/src/device-idle.ts";
import { DeviceBridge, restLength } from "../apps/server/src/device-socket.ts";
import {
  DEFAULT_DEVICE_SETTINGS,
  Devices,
  describeSettings,
  describeStatus,
  deviceToolSpecs,
  pairClaimSchema,
  settingsOf,
} from "../apps/server/src/devices.ts";
import type { WeatherService } from "../apps/server/src/weather.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}`);
    await wait(5);
  }
}

// 4:15 PM on Monday 9 November 2026 in Chicago (CST, UTC-6).
const NOW = Date.parse("2026-11-09T22:15:00Z");

const forecast = {
  forOwner: async () => ({
    weather: {
      place: "Houston, Texas",
      timeZone: "America/Chicago",
      now: { temp: 72, feelsLike: 72, sky: "Partly cloudy", emoji: "⛅" },
      today: { high: 80, low: 65, rain: 30 },
      hours: [],
      days: [],
      alerts: [],
      updatedAt: "",
    },
  }),
} as unknown as WeatherService;

const event = (title: string, start: string, end: string, allDay = false) => ({
  id: title,
  title,
  start,
  end,
  allDay,
  app: "outlook",
});

test("the person's clock offset is worked out for their zone, daylight saving included", () => {
  assert.equal(zoneOffsetMinutes(NOW, "America/Chicago"), -360);
  assert.equal(zoneOffsetMinutes(NOW, "America/New_York"), -300);
  assert.equal(zoneOffsetMinutes(Date.parse("2026-07-01T12:00:00Z"), "America/Chicago"), -300);
  assert.equal(zoneOffsetMinutes(NOW, "Asia/Kolkata"), 330);
  assert.equal(zoneOffsetMinutes(NOW, "UTC"), 0);
});

test("the watch's hello uses a short first name it can draw, and nothing when there's no name", async () => {
  assert.equal(watchName("Mark Hilton"), "Mark");
  assert.equal(watchName("  José  "), "Jose");
  assert.equal(watchName("O'Brien-Smith Jr"), "O'Brien-Smith");
  assert.equal(watchName("Bartholomewsworth"), "Bartholomewswo");
  assert.equal(watchName(undefined), "");
  assert.equal(watchName("<b>"), "b");
  assert.equal(watchName("Dr. Sam Jones"), "Sam", "a title is never the first name");
  assert.equal(watchName("Admin"), "", "the admin account's placeholder name is never used");
  const device = { id: "d1", name: "Watch", model: "x", createdAt: "" };
  const base = {
    timeZone: async () => "America/Chicago",
    weather: () => forecast,
    calendar: async () => ({ events: [], checked: [], failed: [] }),
    now: () => NOW,
  };
  const named = await idleInfo({ ...base, name: async () => "Mark Hilton" }, "o", device);
  assert.equal((named as { nm?: string }).nm, "Mark");
  const failing = await idleInfo(
    { ...base, name: async () => Promise.reject(new Error("down")) },
    "o",
    device,
  );
  assert.equal((failing as { nm?: string }).nm, undefined, "a failed look-up only drops the name");
});

test("the idle facts: the time and offset, the weather in brief, the next meeting that hasn't ended", async () => {
  const device = { id: "d1", name: "Phone", model: "x", createdAt: "" };
  const deps = {
    timeZone: async () => "America/Chicago",
    weather: () => forecast,
    calendar: async () => ({
      events: [
        event("Holiday", "2026-11-09", "2026-11-10", true),
        event("Earlier", "2026-11-09T20:00:00Z", "2026-11-09T21:00:00Z"),
        event("Team sync", "2026-11-10T16:00:00Z", "2026-11-10T17:00:00Z"),
        event("Amazon interview", "2026-11-10T20:30:00Z", "2026-11-10T21:30:00Z"),
      ],
      checked: ["outlook"],
      failed: [],
    }),
    now: () => NOW,
  };
  const info = await idleInfo(deps, "o", device);
  assert.deepEqual(info, {
    type: "idle",
    t: Math.floor(NOW / 1000),
    off: -360,
    after: 10,
    dim: 1,
    da: 0,
    sw: 1,
    sm: 1,
    sb: 1,
    fps: 2,
    face: 0,
    rw: 0,
    dt: 1,
    in: 1,
    lb: 1,
    cm: 1,
    ch: 1,
    ar: 1,
    po: 0,
    vol: 85,
    bs: 1,
    nap: 1,
    dr: 1,
    br: 100,
    oa: 0,
    ac: 0,
    dp: 0,
    wt: 72,
    ws: "Partly cloudy",
    wi: "partly",
    wh: 80,
    wl: 65,
    mc: 1,
    mt: "Team sync",
    ms: Date.parse("2026-11-10T16:00:00Z") / 1000,
    me: Date.parse("2026-11-10T17:00:00Z") / 1000,
  });

  // A meeting in progress counts; a calendar with nothing left says so (mc without a meeting).
  const busy = await idleInfo(
    {
      ...deps,
      calendar: async () => ({
        events: [event("Standup", "2026-11-09T22:00:00Z", "2026-11-09T22:30:00Z")],
        checked: ["outlook"],
        failed: [],
      }),
    },
    "o",
    device,
  );
  assert.equal(busy.mt, "Standup");
  const none = await idleInfo(
    { ...deps, calendar: async () => ({ events: [], checked: ["outlook"], failed: [] }) },
    "o",
    device,
  );
  assert.equal(none.mc, 1);
  assert.equal(none.mt, undefined);
  // Nothing is claimed when the calendar isn't connected or the forecast isn't available.
  const unknown = await idleInfo(
    {
      ...deps,
      weather: () =>
        ({ forOwner: async () => ({ unavailable: "no-area" }) }) as unknown as WeatherService,
      calendar: async () => ({ events: [], checked: [], failed: [] }),
    },
    "o",
    device,
  );
  assert.equal(unknown.wt, undefined);
  assert.equal(unknown.mc, undefined);
});

test("the person's settings turn parts of the idle screen off, and 0 turns it off", async () => {
  const device = {
    id: "d1",
    name: "Phone",
    model: "x",
    createdAt: "",
    settings: { showWeather: false, dim: false },
  };
  let weatherAsked = 0;
  const deps = {
    timeZone: async () => "UTC",
    weather: () =>
      ({
        forOwner: async () => {
          weatherAsked++;
          return { unavailable: "off" };
        },
      }) as unknown as WeatherService,
    calendar: async () => ({ events: [], checked: ["outlook"], failed: [] }),
    now: () => NOW,
  };
  const info = await idleInfo(deps, "o", device);
  assert.equal(info.sw, 0);
  assert.equal(info.dim, 0);
  assert.equal(weatherAsked, 0);
  const off = await idleInfo(deps, "o", { ...device, settings: { idleAfter: 0 } });
  assert.equal(off.after, 0);
  assert.equal(off.mc, undefined);
  assert.deepEqual(settingsOf({}), DEFAULT_DEVICE_SETTINGS);
});

test('"my watch" finds the device, whatever it is named', async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  // One device: "my watch" names the kind of thing, not the device, so it still finds it.
  const one = (await tool.execute({
    do: "settings",
    name: "my watch",
    idle_after_seconds: 30,
  })) as { changed?: boolean; error?: string };
  assert.equal(one.changed, true, one.error);
  assert.match(String(tool.description), /watch/);
  // Two devices, one really named Watch: the word picks it.
  const second = await devices.start("Waveshare", "1.2.3.5");
  await devices.claim("o", pairClaimSchema.parse({ code: second.code, name: "Watch" }));
  const two = (await tool.execute({
    do: "settings",
    name: "the watch",
    idle_after_seconds: 45,
  })) as { changed?: boolean; message?: string };
  assert.equal(two.changed, true);
  assert.match(two.message ?? "", /^Done\. Watch's idle screen/);
  await db.close();
});

test("the home screen defaults to ten seconds and the battery can be hidden by voice", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  const asked = (await tool.execute({ do: "settings", name: "my watch" })) as { message?: string };
  assert.match(
    asked.message ?? "",
    /the idle screen comes on after 10 seconds of quiet, showing the watch face Info, the clock and the date, the weather, the next meeting, the battery level.*animation is smooth/,
  );
  const hidden = (await tool.execute({ do: "settings", show_battery: false })) as {
    message?: string;
  };
  assert.doesNotMatch(hidden.message ?? "", /the battery level/);
  await db.close();
});

test("raise to wake is off until asked, and by voice it goes on and off and reaches the watch", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  const deps = {
    timeZone: async () => "UTC",
    weather: () => undefined,
    calendar: async () => undefined,
    now: () => 1_800_000_000_000,
  };
  const first = (await devices.list("o"))[0];
  assert.ok(first);
  assert.equal((await idleInfo(deps, "o", first)).rw, 0, "a watch that never asked has it off");
  const asked = (await tool.execute({ do: "settings" })) as { message?: string };
  assert.match(asked.message ?? "", /raise to wake is off/);
  const on = (await tool.execute({ do: "settings", raise_to_wake: true })) as {
    changed?: boolean;
    message?: string;
  };
  assert.equal(on.changed, true);
  assert.match(on.message ?? "", /raise to wake is on \(raising the wrist brightens the screen/);
  const second = (await devices.list("o"))[0];
  assert.ok(second);
  assert.equal((await idleInfo(deps, "o", second)).rw, 1, "the watch is told it is on");
  // With dimming off there is nothing to brighten, and the agent says so rather than promising a wake.
  const noDim = (await tool.execute({ do: "settings", dim: false })) as { message?: string };
  assert.match(noDim.message ?? "", /raise to wake is on, but the screen never dims/);
  const off = (await tool.execute({ do: "settings", raise_to_wake: false })) as {
    message?: string;
  };
  assert.match(off.message ?? "", /raise to wake is off/);
  const third = (await devices.list("o"))[0];
  assert.ok(third);
  assert.equal((await idleInfo(deps, "o", third)).rw, 0);
  // Auto-rotate: on until they ask, and "stop it turning" turns it off and reaches the watch.
  assert.equal((await idleInfo(deps, "o", third)).ar, 1, "auto-rotate is on for a new watch");
  const rotating = (await tool.execute({ do: "settings" })) as { message?: string };
  assert.match(rotating.message ?? "", /auto-rotate is on \(the round watch's picture flips/);
  const still = (await tool.execute({ do: "settings", auto_rotate: false })) as {
    message?: string;
  };
  assert.match(still.message ?? "", /auto-rotate is off/);
  const turned = (await devices.list("o"))[0];
  assert.ok(turned);
  assert.equal(
    (await idleInfo(deps, "o", turned)).ar,
    0,
    "the watch is told to keep its picture still",
  );
  await devices.setSettings("o", turned.id, { autoRotate: true });
  // Phone only: off for a new watch; "use my phone instead of Wi-Fi" turns it on and reaches the watch.
  assert.equal((await idleInfo(deps, "o", turned)).po, 0, "phone only is off for a new watch");
  const phoneOnly = (await tool.execute({ do: "settings", phone_only: true })) as {
    message?: string;
  };
  assert.match(phoneOnly.message ?? "", /phone-only mode is on \(the watch's Wi-Fi is off/);
  assert.match(
    phoneOnly.message ?? "",
    /isn't connected right now/,
    "an offline watch: says how to change it there",
  );
  const viaPhone = (await devices.list("o"))[0];
  assert.ok(viaPhone);
  assert.equal((await idleInfo(deps, "o", viaPhone)).po, 1, "the watch is told to use the phone");
  await devices.setSettings("o", viaPhone.id, { phoneOnly: false });
  // A watch whose last report says no phone is linked: phone-only mode isn't turned on, and the agent says how to link one.
  devices.setStatus(viaPhone.id, {
    battery: 80,
    mv: 4000,
    charging: false,
    usb: false,
    wifiDbm: -60,
    upSeconds: 60,
    connects: 1,
    saver: true,
    phoneLinked: false,
  } as never);
  const refused = (await tool.execute({ do: "settings", phone_only: true })) as {
    message?: string;
    changed?: boolean;
  };
  assert.equal(refused.changed, false);
  assert.match(refused.message ?? "", /no linked phone.*Link this phone/);
  assert.equal(settingsOf((await devices.list("o"))[0] as never).phoneOnly, false, "not saved");
  // Speaker volume: 85 until the person asks, then what they chose (0 to 100, never outside it).
  assert.equal((await idleInfo(deps, "o", third)).vol, 85);
  const quieter = (await tool.execute({ do: "settings", volume: 45 })) as { message?: string };
  assert.match(quieter.message ?? "", /the speaker volume is 45 percent/);
  const fourth = (await devices.list("o"))[0];
  assert.ok(fourth);
  assert.equal((await idleInfo(deps, "o", fourth)).vol, 45, "the watch is told the volume");
  assert.equal((await devices.setSettings("o", fourth.id, { volume: 400 })).volume, 100);
  assert.equal((await devices.setSettings("o", fourth.id, { volume: -5 })).volume, 0);
  const muted = (await tool.execute({ do: "settings" })) as { message?: string };
  assert.match(muted.message ?? "", /the speaker is muted/);
  await devices.setSettings("o", fourth.id, { volume: 85 });
  // Brightness, colour, screen off and the double press: by voice, reaching the watch, held to what it can do.
  const looks = (await tool.execute({
    do: "settings",
    brightness: 60,
    color: "blue",
    screen_off_after_seconds: 300,
    double_press: "talk",
  })) as { message?: string };
  assert.match(
    looks.message ?? "",
    /brightness is 60 percent; the colour is blue; the screen goes dark after 5 minutes of quiet; a double press of the big button \(PWR on the 2\.06\) starts hands-free talk/,
  );
  const fifth = (await devices.list("o"))[0];
  assert.ok(fifth);
  const facts = await idleInfo(deps, "o", fifth);
  assert.deepEqual([facts.br, facts.ac, facts.oa, facts.dp], [60, 1, 300, 1], "the watch is told");
  assert.equal(
    (await devices.setSettings("o", fourth.id, { brightness: 2 })).brightness,
    10,
    "never darker than 10%",
  );
  assert.equal(
    (await devices.setSettings("o", fourth.id, { accent: "plaid" as never })).accent,
    "amber",
  );
  await devices.setSettings("o", fourth.id, {
    brightness: 100,
    accent: "amber",
    screenOffAfter: 0,
    doublePress: "record",
  });
  // Turning the idle screen off still reports it.
  const idleOff = (await tool.execute({ do: "settings", idle_after_seconds: 0 })) as {
    message?: string;
  };
  assert.match(
    idleOff.message ?? "",
    /the idle screen is off; the speaker volume is 85 percent; battery saver is on[^;]*; raise to wake is off/,
  );
  await db.close();
});

test("dim after N seconds: said once, it turns dimming on, reaches the watch, and 0 goes back to the usual minute", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  const deps = {
    timeZone: async () => "UTC",
    weather: () => undefined,
    calendar: async () => undefined,
    now: () => 1_800_000_000_000,
  };
  await tool.execute({ do: "settings", dim: false });
  const set = (await tool.execute({ do: "settings", dim_after_seconds: 5 })) as {
    message?: string;
  };
  assert.match(set.message ?? "", /dims after 5 seconds of quiet/);
  const one = (await devices.list("o"))[0];
  assert.ok(one);
  assert.equal(settingsOf(one).dim, true, "saying how soon turns dimming on");
  const info = await idleInfo(deps, "o", one);
  assert.equal(info.da, 5);
  assert.equal(info.dim, 1);
  const back = (await tool.execute({ do: "settings", dim_after_seconds: 0 })) as {
    message?: string;
  };
  assert.match(back.message ?? "", /dims after a minute/);
  const two = (await devices.list("o"))[0];
  assert.ok(two);
  assert.equal((await idleInfo(deps, "o", two)).da, 0);
  // A silly number is held to an hour.
  const big = await devices.setSettings("o", two.id, { dimAfter: 99999 });
  assert.equal(big.dimAfter, 3600);
  await db.close();
});

test("the chat changes a device's idle screen by what's said", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  const seen: string[] = [];
  devices.onSettingsChanged((id) => seen.push(id));
  const set = (await tool.execute({
    do: "settings",
    idle_after_seconds: 60,
    dim: false,
    show_weather: false,
  })) as {
    changed?: boolean;
    message?: string;
  };
  assert.equal(set.changed, true);
  assert.match(
    set.message ?? "",
    /the idle screen comes on after 60 seconds of quiet, showing the watch face Info, the clock and the date, the next meeting, the battery level, and stays bright; Neddy's animation is smooth/,
  );
  const [device] = await devices.list("o");
  assert.deepEqual(settingsOf(device as never), {
    idleAfter: 60,
    dim: false,
    dimAfter: 0,
    showWeather: false,
    showMeeting: true,
    showBattery: true,
    animation: "smooth",
    face: "info",
    raiseToWake: false,
    autoRotate: true,
    phoneOnly: false,
    volume: 85,
    batterySaver: true,
    sleepWhenIdle: true,
    deepRest: true,
    brightness: 100,
    screenOffAfter: 0,
    accent: "amber",
    doublePress: "record",
    notices: true,
    noticeChime: true,
    wakeDoubleTap: true,
    entrance: true,
    batteryMoment: true,
    chargeMoment: true,
  });
  assert.equal(seen.length, 1);
  // Asking without changing anything just says how it is; 0 turns the idle screen off; silly numbers are held to the limits.
  const asked = (await tool.execute({ do: "settings" })) as { message?: string };
  assert.match(asked.message ?? "", /after 60 seconds/);
  const off = (await tool.execute({ do: "settings", idle_after_seconds: 0 })) as {
    message?: string;
  };
  assert.match(off.message ?? "", /the idle screen is off/);
  const listed = (await tool.execute({ do: "list" })) as { devices: { idleScreen: string }[] };
  assert.match(listed.devices[0]?.idleScreen ?? "", /off/);
  await db.close();
});

test("the start-up entrance: on by default, and turned off by voice for the next start", async () => {
  const device = { id: "d1", name: "Phone", model: "x", createdAt: "" };
  const deps = {
    timeZone: async () => "America/Chicago",
    weather: () => forecast,
    calendar: async () => ({ events: [], checked: ["outlook"], failed: [] }),
    now: () => NOW,
  };
  const on = (await idleInfo(deps, "o", device)) as { in?: number };
  assert.equal(on.in, 1, "on unless they turn it off");
  const off = (await idleInfo(deps, "o", {
    ...device,
    settings: { entrance: false },
  } as never)) as { in?: number };
  assert.equal(off.in, 0);
  assert.match(
    describeSettings(settingsOf({ settings: { entrance: false } } as never)),
    /without Neddy's jetpack entrance and goodbye/,
  );
  assert.match(describeSettings(settingsOf({} as never)), /flies in on his jetpack/);
  assert.match(
    describeSettings(settingsOf({} as never)),
    /waves goodbye and flies off/,
    "the goodbye goes with the entrance",
  );
  const quiet = (await idleInfo(deps, "o", {
    ...device,
    settings: { batteryMoment: false, noticeChime: false, chargeMoment: false },
  } as never)) as {
    lb?: number;
    ch?: number;
    cm?: number;
  };
  assert.deepEqual(
    [quiet.lb, quiet.ch, quiet.cm],
    [0, 0, 0],
    "the low-battery animation, the knocks' sound and the charging animation each have a switch",
  );
  assert.equal((on as { cm?: number }).cm, 1, "the charging animation is on by default");
  assert.match(describeSettings(settingsOf({} as never)), /cup of tea/);
  assert.match(
    describeSettings(settingsOf({ settings: { chargeMoment: false } } as never)),
    /no charging animation/,
  );
});

test("a device is sent its idle facts when it connects and when its settings change", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const sent: string[] = [];
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    () => undefined,
    Date.now,
    async (_owner, device) => {
      sent.push(`${device.name}:${settingsOf(device).idleAfter}`);
      const animation = settingsOf(device).animation;
      return {
        type: "idle",
        after: settingsOf(device).idleAfter,
        fps: animation === "saver" ? 0 : animation === "smooth" ? 2 : 1,
        face:
          settingsOf(device).face === "analog"
            ? 1
            : settingsOf(device).face === "neon"
              ? 2
              : settingsOf(device).face === "neddy"
                ? 3
                : 0,
        vol: settingsOf(device).volume,
        dim: settingsOf(device).dim ? 1 : 0,
        ac: ["amber", "blue", "green", "pink"].indexOf(settingsOf(device).accent),
        dp: ["record", "talk", "none"].indexOf(settingsOf(device).doublePress),
        t: 1,
      };
    },
  );
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const polled = await devices.poll(started.pollToken);
  const token = (polled as { token: string }).token;
  const ws = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const text: Record<string, unknown>[] = [];
  ws.on("message", (data: Buffer, isBinary: boolean) => {
    if (!isBinary) text.push(JSON.parse(data.toString()));
  });
  await once(ws, "open");
  await until(() => text.some((event) => event.type === "idle"), "the idle facts on connect");
  assert.deepEqual(sent, ["Desk:10"]);

  const [device] = await devices.list("o");
  await devices.setSettings("o", (device as { id: string }).id, { idleAfter: 90 });
  await until(
    () => text.filter((event) => event.type === "idle").length === 2,
    "the idle facts after a change",
  );
  assert.deepEqual(sent, ["Desk:10", "Desk:90"]);
  assert.equal(text.filter((event) => event.type === "idle")[1]?.after, 90);
  // A setting changed on the watch itself (its menu) is kept and said back.
  ws.send(JSON.stringify({ type: "device.setting", key: "animation", value: 2 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.fps === 2),
    "the animation setting kept and sent back",
  );
  assert.equal(settingsOf((await devices.list("o"))[0] as never).animation, "smooth");
  ws.send(JSON.stringify({ type: "device.setting", key: "animation", value: -5 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.fps === 0),
    "an out-of-range level is held to the limits (saver)",
  );
  // The watch face changed from the watch's menu is kept and said back too.
  ws.send(JSON.stringify({ type: "device.setting", key: "face", value: 1 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.face === 1),
    "the watch face kept and sent back",
  );
  assert.equal(settingsOf((await devices.list("o"))[0] as never).face, "analog");
  // The fourth face (Neddy, his arms are the hands) is kept too, not cut back to the third.
  ws.send(JSON.stringify({ type: "device.setting", key: "face", value: 3 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.face === 3),
    "the Neddy face kept and sent back",
  );
  assert.equal(settingsOf((await devices.list("o"))[0] as never).face, "neddy");
  // The volume changed on the watch's own volume screen is kept and said back too (held to 0..100).
  ws.send(JSON.stringify({ type: "device.setting", key: "volume", value: 40 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.vol === 40),
    "the volume kept and sent back",
  );
  assert.equal(settingsOf((await devices.list("o"))[0] as never).volume, 40);
  ws.send(JSON.stringify({ type: "device.setting", key: "volume", value: 900 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.vol === 100),
    "an out-of-range volume is held to 100",
  );
  // The watch's own Settings pages: brightness, dim after (0 = never), screen off, colour, saver, raise, double press.
  for (const [key, value] of [
    ["brightness", 70],
    ["dimAfter", 120],
    ["screenOffAfter", 300],
    ["accent", 3],
    ["raiseToWake", 1],
    ["autoRotate", 0],
    ["phoneOnly", 1],
    ["doublePress", 2],
  ] as const)
    ws.send(JSON.stringify({ type: "device.setting", key, value }));
  await until(
    () =>
      text
        .filter((event) => event.type === "idle")
        .some((event) => event.dp === 2 && event.ac === 3),
    "the watch's settings kept and said back",
  );
  const kept = settingsOf((await devices.list("o"))[0] as never);
  assert.deepEqual(
    [
      kept.brightness,
      kept.dim,
      kept.dimAfter,
      kept.screenOffAfter,
      kept.accent,
      kept.raiseToWake,
      kept.autoRotate,
      kept.phoneOnly,
      kept.doublePress,
    ],
    [70, true, 120, 300, "pink", true, false, true, "none"],
  );
  ws.send(JSON.stringify({ type: "device.setting", key: "dimAfter", value: 0 }));
  await until(
    () => text.filter((event) => event.type === "idle").some((event) => event.dim === 0),
    "Never on the watch turns dimming off",
  );
  ws.close();
  bridge.stop();
  server.close();
  await db.close();
});

test("battery saver is on by default, goes on and off by voice and reaches the watch; the watch's report is kept and said back", async () => {
  const db = await createStore();
  let now = 1_800_000_000_000;
  const devices = new Devices(db, () => now);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  const deps = {
    timeZone: async () => "UTC",
    weather: () => undefined,
    calendar: async () => undefined,
    now: () => now,
  };
  const device = (await devices.list("o"))[0];
  assert.ok(device);
  assert.equal((await idleInfo(deps, "o", device)).bs, 1, "on until the person says otherwise");
  const off = (await tool.execute({ do: "settings", battery_saver: false })) as {
    message?: string;
  };
  assert.match(off.message ?? "", /battery saver is off/);
  const again = (await devices.list("o"))[0];
  assert.ok(again);
  assert.equal((await idleInfo(deps, "o", again)).bs, 0, "the watch is told it is off");
  // Sleeping with Wi-Fi off when idle: on until the person says otherwise, the watch is told, and it can be turned off by voice.
  assert.equal((await idleInfo(deps, "o", again)).nap, 1, "sleep when idle is on by default");
  const awake = (await tool.execute({
    do: "settings",
    battery_saver: true,
    sleep_when_idle: false,
  })) as {
    message?: string;
  };
  assert.match(awake.message ?? "", /stays connected/);
  const third = (await devices.list("o"))[0];
  assert.ok(third);
  assert.equal((await idleInfo(deps, "o", third)).nap, 0, "the watch is told to stay connected");
  await tool.execute({ do: "settings", sleep_when_idle: true });
  // Deep rest: on by default, said in the settings, told to the watch, and turned off (and back on) by voice. Turning it on also turns
  // on the sleep it is part of.
  const rested = (await devices.list("o"))[0];
  assert.ok(rested);
  assert.equal((await idleInfo(deps, "o", rested)).dr, 1, "deep rest is on by default");
  const noRest = (await tool.execute({ do: "settings", deep_rest: false })) as { message?: string };
  assert.match(noRest.message ?? "", /deep rest is off, so a touch still wakes it/);
  const fourth = (await devices.list("o"))[0];
  assert.ok(fourth);
  assert.equal((await idleInfo(deps, "o", fourth)).dr, 0, "the watch is told deep rest is off");
  await tool.execute({ do: "settings", sleep_when_idle: false });
  const both = (await tool.execute({ do: "settings", deep_rest: true })) as { message?: string };
  assert.match(
    both.message ?? "",
    /only a press of either button wakes it, not a touch or a raise/,
  );
  const fifth = (await devices.list("o"))[0];
  assert.ok(fifth);
  assert.equal(
    (await idleInfo(deps, "o", fifth)).nap,
    1,
    "deep rest needs the sleep it is part of",
  );
  // Before any report the agent says so; after one it says what the watch reported, and how old it is.
  const before = (await tool.execute({ do: "list" })) as { devices: { report: string }[] };
  assert.match(before.devices[0]?.report ?? "", /no report yet/);
  devices.setStatus(again.id, {
    battery: 72,
    millivolts: 3950,
    charging: false,
    usb: false,
    wifiDbm: -61,
    upSeconds: 2040,
    connects: 3,
    saver: true,
  });
  now += 5 * 60_000;
  const after = (await tool.execute({ do: "list" })) as { devices: { report: string }[] };
  assert.match(after.devices[0]?.report ?? "", /battery 72% \(3\.95 V\), running on the battery/);
  assert.match(
    after.devices[0]?.report ?? "",
    /Wi-Fi -61 dBm, on for 34 minutes, connected 3 times/,
  );
  assert.match(after.devices[0]?.report ?? "", /reported 5 minutes ago/);
  assert.doesNotMatch(
    after.devices[0]?.report ?? "",
    /deep rest/,
    "nothing said until it has rested",
  );
  devices.setStatus(again.id, {
    battery: 70,
    millivolts: 3930,
    charging: false,
    usb: false,
    wifiDbm: -61,
    upSeconds: 60,
    connects: 1,
    saver: true,
    deepRests: 3,
    deepRestMinutes: 410,
  });
  const rests = (await tool.execute({ do: "list" })) as { devices: { report: string }[] };
  assert.match(
    rests.devices[0]?.report ?? "",
    /3 deep rests \(410 minutes\) since its battery went in/,
  );
  await db.close();
});

test("a watch's status report over its socket is kept and logged (bad numbers are dropped, not trusted)", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const lines: string[] = [];
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    (line) => lines.push(line),
    Date.now,
    async () => ({ type: "idle", t: 1 }),
  );
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const polled = await devices.poll(started.pollToken);
  const token = (polled as { token: string }).token;
  const ws = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  await once(ws, "open");
  const id = (await devices.list("o"))[0]?.id as string;
  ws.send(
    JSON.stringify({
      type: "device.status",
      battery: 64,
      mv: 3890,
      charging: 0,
      usb: 0,
      rssi: -58,
      up: 600,
      connects: 2,
      saver: 1,
      rest: 4,
      restMin: 380,
    }),
  );
  await until(() => devices.statusOf(id)?.battery === 64, "the status kept");
  assert.ok(lines.some((line) => line.includes("status: battery 64% 3890 mV on battery")));
  assert.ok(
    lines.some((line) => line.includes(", 4 deep rests (380 min)")),
    "the deep rests are logged",
  );
  assert.equal(devices.statusOf(id)?.saver, true);
  ws.send(JSON.stringify({ type: "device.status", battery: 900, mv: "x", rssi: 50, up: -4 }));
  await until(() => devices.statusOf(id)?.battery === null, "a nonsense battery is dropped");
  assert.equal(devices.statusOf(id)?.wifiDbm, null);
  ws.close();
  bridge.stop();
  server.close();
  await db.close();
});

test("by voice, the watch starts a recording or turns its screen off; a watch that isn't connected says so", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const server = createServer();
  const bridge = new DeviceBridge(
    devices,
    () => undefined,
    () => undefined,
  );
  bridge.attach(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Desk" }));
  const token = ((await devices.poll(started.pollToken)) as { token: string }).token;
  const [tool] = deviceToolSpecs(devices, "o");
  const run = (input: Record<string, unknown>) =>
    (tool as { execute: (input: never) => Promise<Record<string, unknown>> }).execute(
      input as never,
    );

  // Not connected yet: nothing is promised, and they're told how to start it on the watch.
  const offline = await run({ do: "record", mode: "meeting" });
  assert.match(String(offline.error), /isn't connected/);
  assert.match(
    String(offline.error),
    /big button \(PWR on the 2\.06\), tap Record and hold the circle/,
  );

  const ws = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/device/audio`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const text: Record<string, unknown>[] = [];
  ws.on("message", (data: Buffer, isBinary: boolean) => {
    if (!isBinary) text.push(JSON.parse(data.toString()));
  });
  await once(ws, "open");
  await until(() => text.some((event) => event.type === "hello"), "the hello");

  const meeting = await run({ do: "record", mode: "meeting", name: "my watch" });
  assert.equal(meeting.asked, true);
  assert.match(String(meeting.message), /meeting recording in a moment/);
  await until(() => text.some((event) => event.type === "device.do"), "the recording request");
  assert.deepEqual(
    text.find((event) => event.type === "device.do"),
    { type: "device.do", do: "record", mode: "meeting" },
  );
  // No mode said: a voice note, written down word for word.
  const note = await run({ do: "record" });
  assert.match(String(note.message), /voice note/);
  await until(
    () => text.filter((event) => event.type === "device.do").length === 2,
    "the second request",
  );
  assert.equal(text.filter((event) => event.type === "device.do")[1]?.mode, "note");

  const dark = await run({ do: "screen_off" });
  assert.equal(dark.asked, true);
  assert.match(
    String(dark.message),
    /double tap/,
    "a dark screen wakes on a double tap (the default)",
  );
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "screen_off"),
    "the screen-off request",
  );

  const off = await run({ do: "power_off" });
  assert.equal(off.asked, true);
  assert.match(String(off.message), /big button/, "it says how to turn the watch back on");
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "power_off"),
    "the power-off request",
  );

  const wifi = await run({ do: "add_wifi" });
  assert.equal(wifi.asked, true);
  assert.match(String(wifi.message), /hotspot/);
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "add_wifi"),
    "the add-Wi-Fi request",
  );

  // "Show me a demo": the watch plays its moments once the answer has played; they're told a tap stops it.
  const demo = await run({ do: "demo" });
  assert.equal(demo.asked, true);
  assert.match(String(demo.message), /about 30 seconds/);
  assert.match(String(demo.message), /cup of tea/);
  assert.match(String(demo.message), /a tap or a press of either button stops it/);
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "demo"),
    "the demo request",
  );

  // "Show me how to use my watch": the tour replays; the reply says it's on the watch and a tap moves it on.
  const tour = await run({ do: "tour" });
  assert.equal(tour.asked, true);
  assert.match(String(tour.message), /small button/);
  assert.match(String(tour.message), /a tap on the watch moves it on/);
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "tour"),
    "the tour request",
  );

  // "Turn on the flashlight on my watch": the watch is asked, and told off again by voice.
  const light = await run({ do: "torch" });
  assert.equal(light.asked, true);
  assert.match(String(light.message), /5 minutes/);
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "torch"),
    "the flashlight request",
  );
  const dark2 = await run({ do: "torch_off" });
  assert.equal(dark2.asked, true);
  await until(
    () => text.some((event) => event.type === "device.do" && event.do === "torch_off"),
    "the flashlight-off request",
  );
  ws.close();
  bridge.stop();
  server.close();
  await db.close();
});

test("saved Wi-Fi can be heard and forgotten by voice, with a yes first and a warning for the last one", async () => {
  const db = await createStore();
  const devices = new Devices(db);
  const started = await devices.start("Waveshare", "1.2.3.4");
  await devices.claim("o", pairClaimSchema.parse({ code: started.code, name: "Watch" }));
  const [tool] = deviceToolSpecs(devices, "o");
  assert.ok(tool);
  // Before the watch has said anything: unknown, never guessed.
  const unknown = (await tool.execute({ do: "list" })) as { devices: { wifi: unknown }[] };
  assert.match(String(unknown.devices[0]?.wifi), /unknown/);

  let saved = ["Home", "Pixel hotspot"];
  const forgot: string[] = [];
  devices.onWifi({
    list: () => ({ networks: saved, inUse: "Home" }),
    connected: () => true,
    forget: async (_id, name) => {
      forgot.push(name);
      saved = saved.filter((net) => net !== name);
      return { status: "saved" };
    },
  });
  const listed = (await tool.execute({ do: "list" })) as {
    devices: { wifi: { saved: string[]; inUseNow: string } }[];
  };
  assert.deepEqual(listed.devices[0]?.wifi, { saved: ["Home", "Pixel hotspot"], inUseNow: "Home" });

  // "Forget my hotspot": a part of the name finds the one, and it asks first.
  const ask = (await tool.execute({ do: "forget_wifi", wifi_name: "hotspot" })) as {
    needsConfirm?: boolean;
    message?: string;
  };
  assert.equal(ask.needsConfirm, true);
  assert.match(ask.message ?? "", /“Pixel hotspot”/);
  assert.deepEqual(forgot, []);
  const done = (await tool.execute({
    do: "forget_wifi",
    wifi_name: "Pixel hotspot",
    confirm: true,
  })) as {
    forgotten?: boolean;
  };
  assert.equal(done.forgotten, true);
  assert.deepEqual(forgot, ["Pixel hotspot"]);

  // A name it doesn't have: it says which it has.
  const which = (await tool.execute({ do: "forget_wifi", wifi_name: "Cafe" })) as {
    error?: string;
  };
  assert.match(which.error ?? "", /Which one\? Watch has saved: “Home”/);
  // The last one: the question warns it can't reach Neddy afterwards.
  const last = (await tool.execute({ do: "forget_wifi", wifi_name: "home" })) as {
    message?: string;
  };
  assert.match(last.message ?? "", /only Wi-Fi it has/);
  // The description sends a forget to forget_wifi, never 'remove'.
  assert.match(String(tool.description), /'remove' is never for a Wi-Fi/);
  await db.close();
});

test("a watch talking through the phone says so in its report, never a made-up Wi-Fi strength", () => {
  const base = {
    at: 0,
    battery: 80,
    millivolts: null,
    charging: false,
    usb: false,
    upSeconds: 600,
    connects: 1,
    saver: true,
  };
  assert.match(describeStatus({ ...base, wifiDbm: -60 }, 0), /Wi-Fi -60 dBm/);
  const phone = describeStatus({ ...base, wifiDbm: null, viaPhone: true }, 0);
  assert.match(phone, /through the phone/);
  assert.doesNotMatch(phone, /dBm/);
});

test("a deep rest's length reads in seconds when short, so one that ends at once stands out", () => {
  assert.equal(restLength(0), "0 s");
  assert.equal(restLength(1), "1 s");
  assert.equal(restLength(119), "119 s");
  assert.equal(restLength(1260), "21 min");
  assert.equal(restLength(5 * 3600 + 1800), "5.5 h");
});
