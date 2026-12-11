/**
 * The Gadgets play kit (owner, 2026-12-09: "make me a whoopee cushion", a Magic 8-Ball, a math game for a
 * son). Every gadget page gets this CSS and this small library, so the model writes only the gadget itself
 * and the hard parts are made once and made well: sounds drawn by Web Audio (no files to fetch), shake and
 * tilt, Neddy's voice, listening for an answer, confetti and a saved high score.
 *
 * A gadget runs sandboxed with no network (the mini app policy), so anything it can't do itself (speak in
 * Neddy's voice, read the phone's motion sensors, listen, buzz, remember) it asks of the page it's shown in
 * by postMessage. Both hosts answer: the app's player and the public play page. With no host (the page
 * opened on its own) the kit falls back to what the browser has.
 */

export const KIT_CSS = `
:root{--bg:#FFF8F0;--fg:#1B1430;--soft:#6B5F80;--card:#FFFFFF;--accent:#FF5A5F;--accent-fg:#FFFFFF;--line:rgba(27,20,48,.14);color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#120E1C;--fg:#F6F2FF;--soft:#B8AECB;--card:#1E1830;--line:rgba(246,242,255,.16)}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg)}
body{font:18px/1.4 ui-rounded,"SF Pro Rounded","Nunito","Segoe UI Rounded",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100dvh;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:manipulation}
[hidden]{display:none!important}
.g-screen{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:max(20px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom));text-align:center}
.g-title{font-size:clamp(26px,8vw,40px);font-weight:800;letter-spacing:-.01em;margin:0;line-height:1.1}
.g-say{font-size:clamp(20px,6vw,28px);font-weight:700;margin:0;min-height:1.4em}
.g-hint{font-size:16px;color:var(--soft);margin:0}
.g-big{appearance:none;border:0;border-radius:999px;background:var(--accent);color:var(--accent-fg);font:inherit;font-size:22px;font-weight:800;min-height:64px;min-width:64px;padding:14px 30px;cursor:pointer;box-shadow:0 6px 0 rgba(0,0,0,.18);transition:transform .08s ease,box-shadow .08s ease}
.g-big:active{transform:translateY(4px);box-shadow:0 2px 0 rgba(0,0,0,.18)}
.g-big:focus-visible,.g-tile:focus-visible{outline:4px solid var(--fg);outline-offset:3px}
.g-big[disabled]{opacity:.5}
.g-quiet{background:var(--card);color:var(--fg);box-shadow:0 0 0 2px var(--line) inset}
.g-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:14px;width:min(100%,420px)}
.g-tile{appearance:none;border:0;border-radius:24px;background:var(--card);color:var(--fg);font:inherit;font-size:28px;font-weight:800;min-height:88px;cursor:pointer;box-shadow:0 0 0 2px var(--line) inset,0 6px 0 rgba(0,0,0,.08)}
.g-tile:active{transform:translateY(3px)}
.g-score{position:fixed;top:max(14px,env(safe-area-inset-top));right:16px;font-weight:800;font-size:20px;background:var(--card);border-radius:999px;padding:6px 14px;box-shadow:0 0 0 2px var(--line) inset}
.g-pop{animation:g-pop .35s cubic-bezier(.2,1.6,.4,1)}
@keyframes g-pop{0%{transform:scale(.6)}100%{transform:scale(1)}}
.g-shake{animation:g-shake .5s ease}
@keyframes g-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-12px) rotate(-3deg)}40%{transform:translateX(10px) rotate(3deg)}60%{transform:translateX(-8px)}80%{transform:translateX(6px)}}
.g-wobble{animation:g-wobble .6s ease}
@keyframes g-wobble{0%,100%{transform:scale(1,1)}30%{transform:scale(1.18,.82)}55%{transform:scale(.9,1.1)}80%{transform:scale(1.04,.96)}}
@media (prefers-reduced-motion:reduce){.g-pop,.g-shake,.g-wobble{animation:none}}
`;

/**
 * The library itself, as one script that runs before the gadget's own. Plain ES2017 so every phone runs it.
 * Keep it small: it is inside every gadget.
 */
export const KIT_JS = String.raw`(function(){
"use strict";
var host = window.parent !== window ? window.parent : null;
var waiting = {}, seq = 0, handlers = {shake:[],tilt:[],bump:[],flip:[],motion:[]};
function send(type, data){ if(!host) return false; var m = data || {}; m.neddyGadget = 1; m.type = type; try{ host.postMessage(m, "*"); return true; }catch(e){ return false; } }
function ask(type, data, fallback, ms){
  return new Promise(function(resolve){
    var id = ++seq; var done = false;
    var finish = function(v){ if(done) return; done = true; delete waiting[id]; resolve(v); };
    waiting[id] = finish;
    var d = data || {}; d.id = id;
    if(!send(type, d)) return fallback ? fallback(finish) : finish(undefined);
    if(ms) setTimeout(function(){ finish(undefined); }, ms);
  });
}
var speaking = false;
// The gadget's own sounds, voice and buzz shake the phone (the speaker and the motor are in it), and on an Android phone that
// read as a shake: a Magic 8-Ball that buzzed and spoke each answer kept answering by itself. Shake and bump are ignored while
// they play and a moment after.
var quietUntil = 0;
function hush(ms){ quietUntil = Math.max(quietUntil, Date.now() + ms); }
function deviceSay(text, finish){
  try{ var u = new SpeechSynthesisUtterance(text); u.rate = 1.02; u.onend = u.onerror = function(){ finish(true); }; speechSynthesis.cancel(); speechSynthesis.speak(u); }
  catch(e){ finish(false); }
}
var ctx = null, master = null;
function audio(){
  if(!ctx){ var A = window.AudioContext || window.webkitAudioContext; if(!A) return null; ctx = new A(); master = ctx.createDynamicsCompressor(); master.connect(ctx.destination); }
  if(ctx.state === "suspended") ctx.resume();
  return ctx;
}
function noiseBuffer(c, seconds){
  var n = Math.max(1, Math.floor(c.sampleRate * seconds)), b = c.createBuffer(1, n, c.sampleRate), d = b.getChannelData(0), last = 0;
  for(var i = 0; i < n; i++){ var w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
  return b;
}
function env(g, t, peak, attack, hold, release){ g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.setValueAtTime(peak, t + attack + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release); }
function tone(c, t, freq, ms, type, peak, to){
  var o = c.createOscillator(), g = c.createGain(); o.type = type || "sine"; o.frequency.setValueAtTime(freq, t);
  if(to) o.frequency.exponentialRampToValueAtTime(to, t + ms / 1000);
  env(g, t, peak || 0.4, 0.008, Math.max(0, ms / 1000 - 0.1), 0.09); o.connect(g); g.connect(master); o.start(t); o.stop(t + ms / 1000 + 0.12);
}
function fartOne(c, t, len, wet, pitch, loud){
  var base = (70 + Math.random() * 30) * pitch;
  var o = c.createOscillator(); o.type = "sawtooth";
  var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 520 + wet * 500; lp.Q.value = 2 + wet * 4;
  var g = c.createGain(); env(g, t, 0.9 * loud, 0.02, Math.max(0.02, len - 0.12), 0.1);
  o.frequency.setValueAtTime(base * 1.25, t);
  for(var s = 0.03; s < len; s += 0.03 + Math.random() * 0.03) o.frequency.linearRampToValueAtTime(base * (0.75 + Math.random() * 0.6) * (1 - 0.3 * s / len), t + s);
  var flutter = c.createGain(); flutter.gain.value = 0.5;
  var lfo = c.createOscillator(); lfo.type = "square"; lfo.frequency.value = 18 + Math.random() * 14 + wet * 10;
  var depth = c.createGain(); depth.gain.value = 0.5; lfo.connect(depth); depth.connect(flutter.gain);
  o.connect(lp); lp.connect(flutter); flutter.connect(g); g.connect(master);
  var n = c.createBufferSource(); n.buffer = noiseBuffer(c, len + 0.2);
  var bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 300 + wet * 600; bp.Q.value = 0.8;
  var ng = c.createGain(); env(ng, t, (0.15 + wet * 0.55) * loud, 0.01, Math.max(0.02, len - 0.1), 0.08);
  n.connect(bp); bp.connect(ng); ng.connect(master);
  o.start(t); lfo.start(t); n.start(t); o.stop(t + len + 0.15); lfo.stop(t + len + 0.15); n.stop(t + len + 0.15);
}
var SOUNDS = {
  fart: function(c, t, o){
    var kind = o.kind || "blast", wet = o.wet == null ? 0.5 : Math.max(0, Math.min(1, o.wet)), pitch = o.pitch || 1, loud = o.loud == null ? 1 : o.loud;
    if(kind === "squeak"){ fartOne(c, t, 0.35 + Math.random() * 0.3, wet * 0.4, 2.6 * pitch, loud * 0.8); return 0.7; }
    if(kind === "rip"){ var at = 0; for(var i = 0; i < 5 + Math.floor(Math.random() * 4); i++){ var l = 0.08 + Math.random() * 0.14; fartOne(c, t + at, l, wet, pitch * (0.9 + Math.random() * 0.4), loud * 0.85); at += l + 0.02 + Math.random() * 0.05; } return at + 0.2; }
    if(kind === "mix"){ var len = 0.6 + Math.random() * 0.4; fartOne(c, t, len, wet, pitch, loud); var a2 = len + 0.08; for(var j = 0; j < 4; j++){ var l2 = 0.07 + Math.random() * 0.1; fartOne(c, t + a2, l2, wet, pitch * 1.3, loud * 0.7); a2 += l2 + 0.04; } return a2 + 0.2; }
    var bl = o.length || (0.7 + Math.random() * 0.6); fartOne(c, t, bl, wet, pitch, loud); return bl + 0.2;
  },
  ding: function(c, t){ tone(c, t, 1318, 700, "sine", 0.35); tone(c, t, 2637, 400, "sine", 0.08); return 0.8; },
  correct: function(c, t){ tone(c, t, 784, 140, "triangle", 0.35); tone(c, t + 0.13, 1175, 260, "triangle", 0.35); return 0.45; },
  wrong: function(c, t){ tone(c, t, 196, 260, "square", 0.18, 150); tone(c, t + 0.22, 147, 360, "square", 0.18, 110); return 0.65; },
  buzz: function(c, t){ tone(c, t, 110, 450, "sawtooth", 0.25); return 0.5; },
  tada: function(c, t){ [523,659,784].forEach(function(f,i){ tone(c, t + i * 0.09, f, 120, "triangle", 0.3); }); tone(c, t + 0.3, 1047, 600, "triangle", 0.35); tone(c, t + 0.3, 784, 600, "sine", 0.15); return 1; },
  boing: function(c, t){ var o = c.createOscillator(), g = c.createGain(), v = c.createOscillator(), vg = c.createGain(); o.type = "sine"; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(520, t + 0.08); o.frequency.exponentialRampToValueAtTime(180, t + 0.6); v.frequency.value = 22; vg.gain.value = 40; v.connect(vg); vg.connect(o.frequency); env(g, t, 0.45, 0.005, 0.25, 0.35); o.connect(g); g.connect(master); o.start(t); v.start(t); o.stop(t + 0.7); v.stop(t + 0.7); return 0.7; },
  pop: function(c, t){ tone(c, t, 900, 60, "sine", 0.5, 180); return 0.12; },
  click: function(c, t){ tone(c, t, 2000, 20, "square", 0.15); return 0.05; },
  tick: function(c, t){ tone(c, t, 1500, 25, "sine", 0.25); return 0.05; },
  beep: function(c, t){ tone(c, t, 880, 160, "square", 0.15); return 0.2; },
  whoosh: function(c, t){ var n = c.createBufferSource(); n.buffer = noiseBuffer(c, 0.8); var f = c.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 1.2; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(3000, t + 0.4); f.frequency.exponentialRampToValueAtTime(600, t + 0.75); var g = c.createGain(); env(g, t, 0.6, 0.15, 0.2, 0.4); n.connect(f); f.connect(g); g.connect(master); n.start(t); n.stop(t + 0.8); return 0.8; },
  drumroll: function(c, t, o){ var len = o.length || 1.6; for(var s = 0; s < len; s += 0.045){ var n = c.createBufferSource(); n.buffer = noiseBuffer(c, 0.05); var g = c.createGain(); env(g, t + s, 0.15 + 0.25 * s / len, 0.002, 0.01, 0.03); n.connect(g); g.connect(master); n.start(t + s); } return len + 0.1; },
  magic: function(c, t){ for(var i = 0; i < 8; i++) tone(c, t + i * 0.06, 1200 + Math.random() * 1800, 160, "sine", 0.12); return 0.7; },
  coin: function(c, t){ tone(c, t, 988, 80, "square", 0.15); tone(c, t + 0.08, 1319, 300, "square", 0.15); return 0.4; },
  alarm: function(c, t){ for(var i = 0; i < 4; i++){ tone(c, t + i * 0.3, 880, 140, "square", 0.2); tone(c, t + i * 0.3 + 0.15, 660, 140, "square", 0.2); } return 1.2; },
  thunder: function(c, t){ var n = c.createBufferSource(); n.buffer = noiseBuffer(c, 2.2); var f = c.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 260; var g = c.createGain(); env(g, t, 1, 0.02, 0.3, 1.8); n.connect(f); f.connect(g); g.connect(master); n.start(t); n.stop(t + 2.2); return 2.2; }
};
var tapped = false, soundAsk = null;
function needTap(){
  if(tapped || soundAsk || !document.body) return;
  soundAsk = document.createElement("button");
  soundAsk.type = "button"; soundAsk.className = "g-big"; soundAsk.textContent = "Tap for sound";
  soundAsk.style.cssText = "position:fixed;left:50%;bottom:max(24px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9998;white-space:nowrap";
  soundAsk.addEventListener("click", function(){ audio(); });
  document.body.appendChild(soundAsk);
}
var G = {
  /** A built-in sound: fart (kind blast|rip|squeak|mix, wet 0-1, pitch, length), ding, correct, wrong, buzz, tada, boing, pop, click, tick, beep, whoosh, drumroll, magic, coin, alarm, thunder. Resolves when it has finished. */
  play: function(name, options){
    var c = audio(), s = SOUNDS[name]; if(!c || !s) return Promise.resolve();
    if(c.state !== "running") needTap();
    var seconds = s(c, c.currentTime + 0.01, options || {}) || 0.3;
    hush(seconds * 1000 + 400);
    return new Promise(function(r){ setTimeout(r, seconds * 1000); });
  },
  /** A plain tone: frequency in Hz, length in ms, wave sine|square|triangle|sawtooth. */
  tone: function(freq, ms, wave){ var c = audio(); if(c) tone(c, c.currentTime + 0.01, freq, ms || 200, wave || "sine", 0.3); hush((ms || 200) + 400); return G.wait(ms || 200); },
  /** Says the words in Neddy's voice (the phone's own voice when there is no Neddy). Resolves when said. One line at a time; under 300 characters. */
  say: function(text){
    text = String(text == null ? "" : text).replace(/\s+/g, " ").trim().slice(0, 300); if(!text) return Promise.resolve(false);
    speaking = true;
    return ask("say", {text: text}, function(finish){ deviceSay(text, finish); }, 30000).then(function(v){ speaking = false; hush(600); return v !== false; });
  },
  get speaking(){ return speaking; },
  /** Listens for the person's answer and resolves with the words heard ("" if nothing). Neddy shows a big Answer button to tap. choices: a few likely answers, to help. */
  listen: function(options){
    var o = options || {};
    return ask("listen", {prompt: String(o.prompt || "").slice(0, 80), choices: (o.choices || []).slice(0, 12).map(String)}, function(finish){
      var heard = window.prompt(o.prompt || "Your answer"); finish(heard || "");
    }, 0).then(function(v){ return typeof v === "string" ? v : ""; });
  },
  /** When the phone is shaken. */
  onShake: function(fn){ handlers.shake.push(fn); startMotion(); },
  /** A sudden jolt: the phone sat on, dropped on a bed, bumped. */
  onBump: function(fn){ handlers.bump.push(fn); startMotion(); },
  /** The phone turned face down. */
  onFlip: function(fn){ handlers.flip.push(fn); startMotion(); },
  /** How the phone leans: fn(x, y), each -1 (left / away) to 1 (right / toward you). */
  onTilt: function(fn){ handlers.tilt.push(fn); startMotion(); },
  /** Every motion reading: fn({ax, ay, az, gx, gy, gz}) in m/s² (g = with gravity). */
  onMotion: function(fn){ handlers.motion.push(fn); startMotion(); },
  /** Buzzes the phone (where phones can). */
  vibrate: function(pattern){
    var p = pattern || 60, total = Array.isArray(p) ? p.reduce(function(a, b){ return a + (Number(b) || 0); }, 0) : Number(p) || 60;
    hush(Math.min(5000, total) + 400);
    if(!send("vibrate", {pattern: p})) try{ navigator.vibrate(p); }catch(e){}
  },
  /** Keeps a small value (a high score) on this device for this gadget. */
  save: function(key, value){ var v = JSON.stringify(value === undefined ? null : value); if(v.length > 4000) return; memory[key] = v; send("save", {key: String(key).slice(0, 40), value: v}); },
  /** Reads a saved value (resolves undefined if there is none). */
  load: function(key){ key = String(key).slice(0, 40); return ask("load", {key: key}, function(finish){ finish(memory[key]); }, 1500).then(function(v){ if(v == null) v = memory[key]; try{ return v == null ? undefined : JSON.parse(v); }catch(e){ return undefined; } }); },
  /** A burst of confetti. */
  confetti: function(){ confetti(); },
  /** Waits ms milliseconds. */
  wait: function(ms){ return new Promise(function(r){ setTimeout(r, ms); }); },
  /** One item picked at random. */
  pick: function(list){ return list[Math.floor(Math.random() * list.length)]; },
  /** A whole number from min to max, both included. */
  random: function(min, max){ return min + Math.floor(Math.random() * (max - min + 1)); },
  /** Restarts an element's animation class (g-pop, g-shake, g-wobble). */
  animate: function(el, name){ if(!el) return; el.classList.remove(name); void el.offsetWidth; el.classList.add(name); }
};
var memory = {};
var motionOn = false, lastShake = 0, lastBump = 0, faceDown = false, peaks = [];
var G_EARTH = 9.81;
function startMotion(){
  if(motionOn) return; motionOn = true;
  // A gadget that reacts to motion (sit on it, shake it) can make a sound before anyone has tapped it,
  // which phones don't allow: ask for the one tap now, not after the first sound is lost.
  var c = audio(); if(c && c.state !== "running" && !tapped) needTap();
  if(!send("motion", {on: true})){
    window.addEventListener("devicemotion", function(e){
      var a = e.accelerationIncludingGravity || {}, b = e.acceleration || {};
      reading({gx: a.x || 0, gy: a.y || 0, gz: a.z || 0, ax: b.x == null ? null : b.x, ay: b.y, az: b.z});
    });
  }
}
function reading(m){
  var now = Date.now();
  handlers.motion.forEach(function(f){ try{ f(m); }catch(e){ report(e); } });
  var x = Math.max(-1, Math.min(1, -(m.gx || 0) / 9.8)), y = Math.max(-1, Math.min(1, (m.gy || 0) / 9.8));
  handlers.tilt.forEach(function(f){ try{ f(x, y); }catch(e){ report(e); } });
  // How hard the phone is being pushed beyond gravity (the same with the phone held any way up).
  var size = Math.sqrt((m.gx || 0) * (m.gx || 0) + (m.gy || 0) * (m.gy || 0) + (m.gz || 0) * (m.gz || 0));
  var push = Math.abs(size - G_EARTH);
  if(speaking || now < quietUntil){ peaks = []; }
  else {
    // A shake is a real shake: three strong pushes (over ~1.1 g) within a second. One knock, a tap on the screen, a hand
    // moving or the phone's own buzz is not.
    if(push > 11 && (!peaks.length || now - peaks[peaks.length - 1] > 90)) peaks.push(now);
    peaks = peaks.filter(function(t){ return now - t < 1000; });
    if(peaks.length >= 3 && now - lastShake > 1000){ lastShake = now; peaks = []; handlers.shake.forEach(function(f){ try{ f(); }catch(e){ report(e); } }); }
    // A bump is one hard jolt (sat on, dropped on a bed): stronger than a shake's single push.
    else if(push > 14 && now - lastBump > 900 && now - lastShake > 1000){ lastBump = now; handlers.bump.forEach(function(f){ try{ f(); }catch(e){ report(e); } }); }
  }
  var down = (m.gz || 0) < -7.5;
  if(down && !faceDown) handlers.flip.forEach(function(f){ try{ f(); }catch(e){ report(e); } });
  faceDown = down;
}
function confetti(){
  var cv = document.createElement("canvas"), dpr = Math.min(2, window.devicePixelRatio || 1), w = innerWidth, h = innerHeight;
  cv.width = w * dpr; cv.height = h * dpr; cv.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999";
  document.body.appendChild(cv); var g = cv.getContext("2d"); g.scale(dpr, dpr);
  var colors = ["#FF5A5F","#FFB400","#00A699","#7B61FF","#FF7AC6","#3EC1F3"], bits = [];
  for(var i = 0; i < 120; i++) bits.push({x: w / 2, y: h / 3, vx: (Math.random() - .5) * 14, vy: -Math.random() * 13 - 4, r: Math.random() * 6.28, s: 6 + Math.random() * 6, c: colors[i % colors.length]});
  var t0 = performance.now();
  (function frame(t){ g.clearRect(0, 0, w, h); bits.forEach(function(b){ b.vy += 0.35; b.x += b.vx; b.y += b.vy; b.r += 0.2; g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.fillStyle = b.c; g.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); g.restore(); });
    if(t - t0 < 2200) requestAnimationFrame(frame); else cv.remove(); })(t0);
}
function report(e){ send("error", {message: String(e && e.message || e).slice(0, 300)}); }
window.addEventListener("error", function(e){ report(e.error || e.message); });
window.addEventListener("unhandledrejection", function(e){ report(e.reason); });
window.addEventListener("message", function(e){
  var m = e.data; if(!m || m.neddyGadget !== 1 || (host && e.source !== host)) return;
  if(m.type === "motion"){ reading(m); return; }
  if(m.type === "answer" && waiting[m.id]) waiting[m.id](m.value);
});
document.addEventListener("pointerdown", function(){ tapped = true; audio(); if(soundAsk){ soundAsk.remove(); soundAsk = null; } }, {capture: true});
window.G = G;
send("ready", {});
})();`;

/** The kit as the model reads it: what it gives, so it writes only the gadget. */
export function kitGuide() {
  return `THE KIT (already on the page; don't rewrite any of it)
CSS classes and variables:
- .g-screen: a full-screen centred column (use one per screen; show/hide screens with the hidden attribute).
- .g-title (big heading), .g-say (a big line of text), .g-hint (small grey help line).
- .g-big: a big round button (64px tall, accent colour). Add .g-quiet for a plain one. .g-grid holds .g-tile buttons (big square tiles for answers or choices).
- .g-score: a small score badge in the top right.
- Animations: G.animate(element, "g-pop" | "g-shake" | "g-wobble").
- Colours: var(--bg), var(--fg), var(--soft), var(--card), var(--accent), var(--accent-fg), var(--line). The accent comes from the meta "color" (kept to a tested set) and --accent-fg is chosen to read on it; don't set them yourself. Set --bg if the gadget wants its own world; light and dark must both stay readable.

The G library (all methods are ready when your script runs):
- G.play(name, options) → Promise. Built-in sounds, no files: "fart" (options {kind: "blast"|"rip"|"squeak"|"mix", wet: 0..1 (0 dry, 1 very wet and raspy), pitch: 0.5..2, length: seconds}), "ding", "correct", "wrong", "buzz", "tada", "boing", "pop", "click", "tick", "beep", "whoosh", "drumroll" ({length}), "magic", "coin", "alarm", "thunder".
- G.tone(hz, ms, wave) → Promise: a plain note.
- G.say(text) → Promise: says it in Neddy's voice (under 300 characters, one line at a time; await it before the next). Use it for questions, answers and reactions in talking gadgets.
- G.listen({prompt, choices}) → Promise<string>: Neddy shows a big Answer button, listens, and gives back the words heard ("" for nothing). Numbers may come back as words ("seven") or digits: accept both. Always also offer tap answers (.g-tile) so it works without talking.
- G.onShake(fn), G.onBump(fn) (a sudden jolt: sat on, bumped, dropped on a bed), G.onFlip(fn) (turned face down), G.onTilt(fn(x, y)) (-1..1 each), G.onMotion(fn(reading)). The phone may ask once to allow motion; Neddy handles that. ALWAYS give a tap way to do the same thing too (a computer has no motion).
- G.vibrate(ms), G.confetti(), G.wait(ms), G.pick(list), G.random(min, max).
- G.save(key, value) and await G.load(key): a small saved value on this device (a high score).
Sound needs one tap first on phones, so the first screen has a big button to start or the gadget reacts to taps.`;
}

export interface GadgetParts {
  title: string;
  description?: string;
  emoji: string;
  color: string;
  uses: string[];
  html: string;
  css?: string;
  js: string;
}

/**
 * The colours a gadget's tile and buttons can be: tested on Home's light and dark cards. Whatever the
 * model picks is moved to the nearest one, so a near-white tile never vanishes on the cream card.
 */
export const GADGET_COLOURS = [
  "#FF5A5F",
  "#FF5A8A",
  "#FF8A3D",
  "#E8A317",
  "#2FA866",
  "#19A39A",
  "#2F8FE0",
  "#5B4BD6",
  "#9B4BD6",
  "#4A5A75",
] as const;
const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
/** The palette colour nearest the one asked for (by eye-weighted distance). */
export function gadgetColour(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return GADGET_COLOURS[0];
  const [r, g, b] = rgb(color) as [number, number, number];
  let best: string = GADGET_COLOURS[0];
  let far = Number.POSITIVE_INFINITY;
  for (const option of GADGET_COLOURS) {
    const [R, G, B] = rgb(option) as [number, number, number];
    const d = 2 * (r - R) ** 2 + 4 * (g - G) ** 2 + 3 * (b - B) ** 2;
    if (d < far) {
      far = d;
      best = option;
    }
  }
  return best;
}
/** Dark words on a light accent, white on the rest, so button text stays readable. */
export function accentInk(hex: string) {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex) as [number, number, number];
  // Whichever reads better on it (a brightness cut-off of 0.4 put white on orange at 2.3:1). #1B1430's luminance is 0.0095.
  const light = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.0595 ? "#FFFFFF" : "#1B1430";
}

/** The whole page: the kit's style, the gadget's style, its markup, the kit, then its script. */
export function assembleGadget(parts: Pick<GadgetParts, "color" | "html" | "css" | "js">) {
  const accent = gadgetColour(parts.color);
  const css = (parts.css ?? "").replaceAll("</style", "<\\/style");
  const js = parts.js.replaceAll("</script", "<\\/script");
  return `<style>${KIT_CSS}:root{--accent:${accent};--accent-fg:${accentInk(accent)}}${css}</style>${parts.html}<script>${KIT_JS}</script><script>${js}</script>`;
}
