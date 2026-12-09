import type { Gadget } from "./gadgets.ts";

/**
 * The page a share link opens, for anyone (no Neddy account needed): the gadget full screen in its own
 * sandboxed frame, a slim bar with its name, and "Have Neddy? Add it". This page is the gadget's host: it
 * answers the kit's requests (speak with the phone's own voice, listen, motion, buzz, remember) the same
 * way the app's player does, with what a browser has.
 */
const esc = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** The host page's own policy: its inline script and style, the gadget's frame from this server, nothing else. */
export const PLAY_PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; img-src data:; base-uri 'none'; form-action 'none'";

/** The host side of the kit's messages: the same answers the app gives, from the browser alone. */
export const HOST_JS = `(function(){
var cover = document.getElementById("start");
cover.addEventListener("click", function(){
  try{ speechSynthesis.speak(new SpeechSynthesisUtterance("")); }catch(e){}
  cover.hidden = true;
});
var frame = document.getElementById("gadget"), answerBox = document.getElementById("answer"), motionBox = document.getElementById("motion");
var key = "neddy-gadget:" + frame.dataset.key + ":";
function reply(id, value){ frame.contentWindow.postMessage({neddyGadget: 1, type: "answer", id: id, value: value}, "*"); }
var motionWanted = false, motionLive = false, last = 0;
function motion(e){
  var now = Date.now(); if(now - last < 45) return; last = now;
  var a = e.accelerationIncludingGravity || {}, b = e.acceleration || {};
  frame.contentWindow.postMessage({neddyGadget: 1, type: "motion", gx: a.x || 0, gy: a.y || 0, gz: a.z || 0, ax: b.x, ay: b.y, az: b.z}, "*");
}
function startMotion(){ if(motionLive) return; motionLive = true; motionBox.hidden = true; window.addEventListener("devicemotion", motion); }
document.getElementById("motion-on").addEventListener("click", function(){
  var D = window.DeviceMotionEvent;
  if(D && typeof D.requestPermission === "function") D.requestPermission().then(function(s){ if(s === "granted") startMotion(); else motionBox.hidden = true; }).catch(function(){ motionBox.hidden = true; });
  else startMotion();
});
document.getElementById("motion-no").addEventListener("click", function(){ motionBox.hidden = true; });
var listening = null;
function listen(id, prompt, choices){
  var R = window.SpeechRecognition || window.webkitSpeechRecognition;
  answerBox.hidden = false; document.getElementById("answer-label").textContent = prompt || "Your answer";
  var picks = document.getElementById("answer-choices"); picks.textContent = ""; document.getElementById("answer-trouble").textContent = "";
  (choices || []).slice(0, 8).forEach(function(choice){
    var b = document.createElement("button"); b.type = "button"; b.className = "quiet"; b.textContent = String(choice).slice(0, 24);
    b.onclick = function(){ finish(String(choice)); }; picks.appendChild(b);
  });
  var input = document.getElementById("answer-typed"); input.value = "";
  listening = {id: id};
  var finish = function(text){ if(!listening || listening.id !== id) return; listening = null; answerBox.hidden = true; reply(id, text || ""); };
  document.getElementById("answer-send").onclick = function(){ finish(input.value.trim()); };
  input.onkeydown = function(e){ if(e.key === "Enter") finish(input.value.trim()); };
  document.getElementById("answer-skip").onclick = function(){ finish(""); };
  var talk = document.getElementById("answer-talk");
  talk.hidden = !R;
  talk.onclick = function(){
    try{ var r = new R(); r.lang = navigator.language || "en-US"; r.interimResults = false; r.maxAlternatives = 1;
      talk.textContent = "Listening…"; r.onresult = function(e){ finish(e.results[0][0].transcript); };
      r.onerror = function(){ talk.textContent = "Tap to talk"; document.getElementById("answer-trouble").textContent = (choices || []).length ? "Couldn’t hear that. Tap an answer or type it." : "Couldn’t hear that. Type your answer instead."; };
      r.onend = function(){ talk.textContent = "Tap to talk"; }; r.start(); }
    catch(e){ talk.hidden = true; }
  };
}
window.addEventListener("message", function(e){
  if(e.source !== frame.contentWindow) return;
  var m = e.data; if(!m || m.neddyGadget !== 1) return;
  if(m.type === "say"){
    var text = String(m.text || "").slice(0, 300);
    // Some phones stay silent until the page itself is tapped, and then never say "done": don't keep the gadget waiting.
    var said = false, done = function(v){ if(!said){ said = true; reply(m.id, v); } };
    setTimeout(function(){ done(true); }, 1500 + text.length * 90);
    try{ var u = new SpeechSynthesisUtterance(text); u.onend = u.onerror = function(){ done(true); }; speechSynthesis.cancel(); speechSynthesis.speak(u); }
    catch(err){ done(false); }
  } else if(m.type === "listen") listen(m.id, String(m.prompt || "").slice(0, 80), Array.isArray(m.choices) ? m.choices : []);
  else if(m.type === "motion" && !motionWanted){
    motionWanted = true;
    var D = window.DeviceMotionEvent;
    if(D && typeof D.requestPermission === "function") motionBox.hidden = false; else startMotion();
  }
  else if(m.type === "vibrate"){ try{ navigator.vibrate(m.pattern); }catch(err){} }
  else if(m.type === "save"){ try{ localStorage.setItem(key + String(m.key).slice(0, 40), String(m.value).slice(0, 4000)); }catch(err){} }
  else if(m.type === "load"){ var v = null; try{ v = localStorage.getItem(key + String(m.key).slice(0, 40)); }catch(err){} reply(m.id, v); }
});
})();`;

export function playPage(
  gadget: Pick<Gadget, "title" | "emoji" | "description">,
  token: string,
  addUrl?: string,
  siteUrl?: string,
) {
  const title = esc(gadget.title);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${PLAY_PAGE_POLICY}"><meta name="robots" content="noindex">
<title>${esc(gadget.emoji)} ${title}</title>
<meta property="og:title" content="${esc(gadget.emoji)} ${title}"><meta property="og:description" content="${esc(gadget.description ?? "A gadget made with Neddy. Tap to play.")}">
<style>
:root{--bg:#FCFCFC;--fg:#11191C;--soft:#5B6670;--bar:#FFFFFF;--line:rgba(17,25,28,.12);--accent:#6C4CF1}
@media (prefers-color-scheme:dark){:root{--bg:#000;--fg:#F3F3F5;--soft:#A9AFB8;--bar:#111114;--line:rgba(243,243,245,.14)}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{display:flex;flex-direction:column;height:100dvh}
header{display:flex;align-items:center;gap:10px;padding:max(10px,env(safe-area-inset-top)) 14px 10px;background:var(--bar);border-bottom:1px solid var(--line)}
header h1{font-size:17px;margin:0;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header small{display:block;color:var(--soft);font-size:13px;font-weight:400}
.start{position:absolute;inset:0;display:grid;place-items:center;background:rgba(0,0,0,.35);border:0;border-radius:0;width:100%;min-height:0;padding:0;z-index:2;cursor:pointer;color:#fff;font-size:22px}
.start[hidden]{display:none}.start span{background:var(--accent);padding:16px 30px;border-radius:999px;font-weight:800}
.add{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:999px;background:var(--accent);color:#fff;text-decoration:none;font-weight:700;white-space:nowrap}
.add:focus-visible,button:focus-visible{outline:3px solid var(--fg);outline-offset:2px}
main{flex:1;position:relative;min-height:0}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff}
.sheet{position:absolute;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));background:var(--bar);border-radius:20px;padding:16px;box-shadow:0 10px 40px rgba(0,0,0,.25);display:grid;gap:10px}
.sheet[hidden]{display:none}.sheet p{margin:0;font-weight:700;font-size:18px}
.row{display:flex;gap:10px;flex-wrap:wrap}
button,input{font:inherit;min-height:48px;border-radius:14px}
button{border:0;padding:0 18px;font-weight:700;background:var(--accent);color:#fff;cursor:pointer}
button.quiet{background:transparent;color:var(--fg);box-shadow:inset 0 0 0 1.5px var(--line)}
input{flex:1;min-width:0;border:1.5px solid var(--line);background:var(--bg);color:var(--fg);padding:0 14px}
</style></head><body>
<header><h1>${esc(gadget.emoji)} ${title}<small>Made with Neddy${siteUrl ? ` · <a href="${esc(siteUrl)}" style="color:inherit">What’s Neddy?</a>` : ""}</small></h1>${addUrl ? `<a class="add" href="${esc(addUrl)}">Have Neddy? Add it</a>` : ""}</header>
<main>
<button class="start" id="start" type="button"><span>Tap to play</span></button>
<iframe id="gadget" data-key="${esc(token.slice(0, 12))}" title="${title}" src="/g/${esc(token)}/play" sandbox="allow-scripts allow-modals" allow="autoplay" referrerpolicy="no-referrer"></iframe>
<div class="sheet" id="motion" hidden role="dialog" aria-label="Motion"><p>This gadget reacts when you move your phone.</p><div class="row"><button id="motion-on" type="button">Allow motion</button><button id="motion-no" class="quiet" type="button">Not now</button></div></div>
<div class="sheet" id="answer" hidden role="dialog" aria-label="Your answer"><p id="answer-label">Your answer</p><small id="answer-trouble" role="alert"></small><div class="row" id="answer-choices"></div><div class="row"><button id="answer-talk" type="button">Tap to talk</button><input id="answer-typed" aria-label="Type your answer" placeholder="or type it" autocomplete="off"><button id="answer-send" type="button">Send</button><button id="answer-skip" class="quiet" type="button">Skip</button></div></div>
</main>
<script>${HOST_JS}</script>
</body></html>`;
}
