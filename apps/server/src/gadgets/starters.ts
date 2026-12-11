import type { GadgetParts } from "./kit.ts";

/**
 * Tested starting points for the gadgets people ask for most (owner, 2026-12-11: a tic-tac-toe that took no taps and a Magic
 * 8-Ball that answered itself, one after the other). Writing each from nothing gave a different program every time; adapting one
 * that is known to work keeps what makes it work (a guard against double answers, real buttons for every square, shake that is
 * also a tap). Each passed the worker's play-through (apps/worker/src/render.ts playThrough): quiet when left alone, every
 * control answers, nothing talks by itself afterwards. Plain code picks one from the request's words, like turn-coach.ts.
 */
export interface Starter {
  kind: string;
  /** Words in a request that mean this kind. */
  matches: RegExp;
  parts: GadgetParts;
}

const eightBall: Starter = {
  kind: "magic 8-ball",
  matches:
    /\b(magic )?(8|eight)[- ]?ball\b|\bfortune(?! cookie)|\boracle\b|\byes[- ]or[- ]no\b|\bcrystal ball\b/i,
  parts: {
    title: "Magic 8-Ball",
    description: "Ask a yes-or-no question, then shake or tap for the answer.",
    emoji: "🎱",
    color: "#5B4BD6",
    uses: ["sound", "voice", "motion"],
    html: `<div class="g-screen">
  <h1 class="g-title">Magic 8-Ball</h1>
  <p class="g-say" id="hint">Ask a yes or no question, then shake or tap.</p>
  <div class="ball-wrap">
    <div class="ball-shadow"></div>
    <button class="ball-btn" id="ballBtn" aria-label="Shake or tap to ask the Magic 8-Ball">
      <svg viewBox="0 0 200 200" width="100%" height="100%" aria-hidden="true">
        <defs><radialGradient id="ballGrad" cx="35%" cy="28%" r="80%"><stop offset="0%" stop-color="#5c5c5c"/><stop offset="35%" stop-color="#1c1c1c"/><stop offset="100%" stop-color="#000"/></radialGradient></defs>
        <circle cx="100" cy="100" r="95" fill="url(#ballGrad)" stroke="#000" stroke-width="2"/>
        <ellipse cx="62" cy="52" rx="26" ry="16" fill="#fff" opacity="0.12" transform="rotate(-25 62 52)"/>
        <circle cx="100" cy="125" r="55" fill="#0c1958" stroke="#000" stroke-width="2"/>
        <polygon points="100,95 72,140 128,140" fill="#13279c" stroke="#fff" stroke-width="1.5"/>
      </svg>
      <span class="answer-text" id="answerText">8</span>
    </button>
  </div>
  <p class="g-hint">Tap the ball if you can't shake it.</p>
</div>`,
    css: `.ball-wrap{position:relative;width:min(62vw,260px);height:min(62vw,260px);margin:10px auto 4px}
.ball-shadow{position:absolute;left:15%;bottom:-14px;width:70%;height:18px;background:radial-gradient(closest-side,rgba(0,0,0,.35),transparent);border-radius:50%}
.ball-btn{position:relative;width:100%;height:100%;background:none;border:0;padding:0;cursor:pointer;border-radius:50%;display:block;touch-action:manipulation}
.ball-btn:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.ball-btn svg{display:block;filter:drop-shadow(0 10px 14px rgba(0,0,0,.35))}
.answer-text{position:absolute;left:30%;top:52%;width:40%;height:22%;display:flex;align-items:center;justify-content:center;text-align:center;color:#fff;font-weight:700;font-size:clamp(11px,3.4vw,14px);line-height:1.15}`,
    js: `const ballBtn = document.getElementById("ballBtn");
const answerEl = document.getElementById("answerText");
const hint = document.getElementById("hint");
const ANSWERS = ["It is certain", "Without a doubt", "Yes", "You may rely on it", "Most likely", "Outlook good", "Signs point to yes", "Reply hazy, try again", "Ask again later", "Better not tell you now", "Concentrate and ask again", "Don't count on it", "My reply is no", "Outlook not so good", "Very doubtful"];
// One answer at a time: a shake or tap while it's answering is ignored, and an answer never starts the next one.
let busy = false;
async function ask() {
  if (busy) return;
  busy = true;
  hint.textContent = "Shaking...";
  answerEl.textContent = "";
  G.vibrate(40);
  G.animate(ballBtn, "g-shake");
  await G.play("magic");
  const answer = G.pick(ANSWERS);
  answerEl.textContent = answer;
  G.animate(ballBtn, "g-pop");
  hint.textContent = "Ask another question, then shake or tap.";
  await G.say(answer);
  busy = false;
}
ballBtn.addEventListener("click", ask);
G.onShake(ask);`,
  },
};

const boardGame: Starter = {
  kind: "two-player board game",
  matches:
    /\btic[- ]?tac[- ]?toe\b|\bnoughts\b|\bconnect (4|four)\b|\bboard game\b|\btwo[- ]player\b|\b2[- ]player\b|\bcheckers\b|\bdots and boxes\b/i,
  parts: {
    title: "Tic Tac Toe",
    description: "Take turns with a friend: three in a row wins.",
    emoji: "❎",
    color: "#2F8FE0",
    uses: ["sound"],
    html: `<div class="g-screen">
  <div class="g-score" id="score">X 0 · O 0</div>
  <h1 class="g-title">Tic Tac Toe</h1>
  <p class="g-say" id="status" aria-live="polite">X's turn</p>
  <div class="board" id="board">
    <button class="cell" data-i="0" aria-label="row 1 column 1"></button><button class="cell" data-i="1" aria-label="row 1 column 2"></button><button class="cell" data-i="2" aria-label="row 1 column 3"></button>
    <button class="cell" data-i="3" aria-label="row 2 column 1"></button><button class="cell" data-i="4" aria-label="row 2 column 2"></button><button class="cell" data-i="5" aria-label="row 2 column 3"></button>
    <button class="cell" data-i="6" aria-label="row 3 column 1"></button><button class="cell" data-i="7" aria-label="row 3 column 2"></button><button class="cell" data-i="8" aria-label="row 3 column 3"></button>
  </div>
  <button class="g-big g-quiet" id="again">New game</button>
</div>`,
    css: `.board{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;width:min(72vw,290px);aspect-ratio:1;margin:14px 0}
.cell{background:var(--card);border:2px solid var(--line);border-radius:16px;font-size:2.6rem;font-weight:800;color:var(--fg);cursor:pointer;touch-action:manipulation}
.cell:disabled{cursor:default}
.cell.x{color:var(--accent)}
.cell.win{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}
#status{min-height:1.6em}`,
    js: `const cells = Array.from(document.querySelectorAll(".cell"));
const statusEl = document.getElementById("status");
const scoreEl = document.getElementById("score");
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
let board = Array(9).fill("");
let turn = "X";
let over = false;
const scores = { X: 0, O: 0 };
function winner() {
  for (const [a, b, c] of LINES) if (board[a] && board[a] === board[b] && board[b] === board[c]) return [a, b, c];
  return null;
}
function place(cell) {
  const i = Number(cell.dataset.i);
  if (over || board[i]) return;
  board[i] = turn;
  cell.textContent = turn;
  cell.classList.toggle("x", turn === "X");
  cell.disabled = true;
  G.play("click", { pitch: turn === "X" ? 1 : 0.8 });
  G.animate(cell, "g-pop");
  const line = winner();
  if (line) {
    over = true;
    scores[turn]++;
    scoreEl.textContent = "X " + scores.X + " · O " + scores.O;
    statusEl.textContent = turn + " wins!";
    line.forEach((n) => cells[n].classList.add("win"));
    G.play("tada");
    G.confetti();
    cells.forEach((c) => { c.disabled = true; });
    return;
  }
  if (board.every(Boolean)) {
    over = true;
    statusEl.textContent = "It's a draw!";
    G.play("boing");
    return;
  }
  turn = turn === "X" ? "O" : "X";
  statusEl.textContent = turn + "'s turn";
}
function newGame() {
  board = Array(9).fill("");
  turn = "X";
  over = false;
  cells.forEach((c) => { c.textContent = ""; c.disabled = false; c.classList.remove("x", "win"); });
  statusEl.textContent = "X's turn";
  G.play("pop");
}
cells.forEach((c) => c.addEventListener("click", () => place(c)));
document.getElementById("again").addEventListener("click", newGame);`,
  },
};

const quiz: Starter = {
  kind: "quiz",
  matches:
    /\bquiz\b|\btrivia\b|\bmaths?\b|\bspelling\b|\btimes tables?\b|\bflash ?cards?\b|\bmultiplication\b|\baddition\b|\bguess the\b/i,
  parts: {
    title: "Math Quiz",
    description: "Ten quick sums: tap the right answer.",
    emoji: "🧮",
    color: "#2FA866",
    uses: ["sound", "voice"],
    html: `<div class="g-screen" id="start">
  <div class="quiz-art" aria-hidden="true">➕</div>
  <h1 class="g-title">Math Quiz</h1>
  <p class="g-say">Ten quick sums. Ready?</p>
  <button class="g-big" id="go">Start</button>
</div>
<div class="g-screen" id="play" hidden>
  <div class="g-score" id="score">0 / 0</div>
  <p class="g-hint" id="count">Question 1 of 10</p>
  <p class="question" id="question" aria-live="polite"></p>
  <div class="g-grid" id="choices"></div>
</div>
<div class="g-screen" id="end" hidden>
  <div class="quiz-art" aria-hidden="true">🏆</div>
  <h1 class="g-title" id="result"></h1>
  <p class="g-say" id="praise"></p>
  <button class="g-big" id="again">Play again</button>
</div>`,
    css: `.quiz-art{font-size:72px;line-height:1;margin-bottom:8px}
.question{font-size:clamp(40px,12vw,64px);font-weight:800;margin:12px 0 18px;min-height:1.2em}
#choices{grid-template-columns:repeat(2,1fr);width:min(80vw,320px)}
.g-tile{font-size:28px;font-weight:800}
.g-tile.right{background:#2FA866;color:#fff}
.g-tile.wrong{opacity:.45}`,
    js: `const TOTAL = 10;
const screens = { start: document.getElementById("start"), play: document.getElementById("play"), end: document.getElementById("end") };
const qEl = document.getElementById("question");
const choicesEl = document.getElementById("choices");
const scoreEl = document.getElementById("score");
const countEl = document.getElementById("count");
let asked = 0, right = 0, answer = 0, waiting = false;
function show(name) { for (const k in screens) screens[k].hidden = k !== name; }
function makeQuestion() {
  const a = G.random(1, 10), b = G.random(1, 10);
  answer = a + b;
  return { text: a + " + " + b, spoken: a + " plus " + b };
}
function choicesFor(n) {
  const set = new Set([n]);
  while (set.size < 4) { const c = n + G.random(-4, 4); if (c >= 0) set.add(c); }
  return Array.from(set).sort(() => Math.random() - 0.5);
}
async function next() {
  if (asked === TOTAL) return finish();
  asked++;
  const q = makeQuestion();
  qEl.textContent = q.text + " = ?";
  countEl.textContent = "Question " + asked + " of " + TOTAL;
  choicesEl.innerHTML = "";
  for (const c of choicesFor(answer)) {
    const b = document.createElement("button");
    b.className = "g-tile";
    b.textContent = c;
    b.addEventListener("click", () => pick(b, c));
    choicesEl.appendChild(b);
  }
  waiting = true;
  await G.say("What is " + q.spoken + "?");
}
async function pick(button, value) {
  // One answer per question: a second tap while the next one comes is ignored.
  if (!waiting) return;
  waiting = false;
  if (value === answer) {
    right++;
    button.classList.add("right");
    G.animate(button, "g-pop");
    await G.play("correct");
  } else {
    button.classList.add("wrong");
    Array.from(choicesEl.children).forEach((b) => { if (Number(b.textContent) === answer) b.classList.add("right"); });
    G.animate(button, "g-shake");
    await G.play("wrong");
    await G.wait(500);
  }
  scoreEl.textContent = right + " / " + asked;
  next();
}
async function finish() {
  show("end");
  document.getElementById("result").textContent = right + " out of " + TOTAL + "!";
  const words = right === TOTAL ? "Perfect! Every single one." : right >= 7 ? "Brilliant work!" : right >= 4 ? "Nice going, keep practising!" : "Good try! Let's go again.";
  document.getElementById("praise").textContent = words;
  if (right >= 7) G.confetti();
  G.play("tada");
  await G.say(right + " out of " + TOTAL + ". " + words);
}
function start() { asked = 0; right = 0; scoreEl.textContent = "0 / 0"; show("play"); next(); }
document.getElementById("go").addEventListener("click", start);
document.getElementById("again").addEventListener("click", start);`,
  },
};

const soundboard: Starter = {
  kind: "whoopee cushion or soundboard",
  matches:
    /\bwhoopee\b|\bfarts?\b|\bfarting\b|\bsound ?board\b|\bbuzzer\b|\bair ?horn\b|\bsound effects?\b|\bdrum ?roll\b|\bnoise maker\b/i,
  parts: {
    title: "Whoopee Cushion",
    description: "Tap the cushion, or sit on the phone, for a rude noise.",
    emoji: "💨",
    color: "#FF5A8A",
    uses: ["sound", "motion"],
    html: `<div class="g-screen">
  <h1 class="g-title">Whoopee Cushion</h1>
  <button class="cushion" id="cushion" aria-label="Squash the cushion">
    <svg viewBox="0 0 220 170" width="100%" height="100%" aria-hidden="true">
      <defs><radialGradient id="cg" cx="40%" cy="35%" r="75%"><stop offset="0%" stop-color="#ff9ab8"/><stop offset="60%" stop-color="#ff5a8a"/><stop offset="100%" stop-color="#c8336a"/></radialGradient></defs>
      <path d="M170 92 L212 80 Q218 92 212 104 Z" fill="#c8336a"/>
      <ellipse cx="100" cy="92" rx="92" ry="66" fill="url(#cg)"/>
      <ellipse cx="72" cy="62" rx="30" ry="14" fill="#fff" opacity=".35" transform="rotate(-18 72 62)"/>
    </svg>
  </button>
  <p class="g-hint">Tap it, or put the phone down and sit on it.</p>
  <div class="g-grid sounds">
    <button class="g-tile" data-kind="blast">Big blast</button>
    <button class="g-tile" data-kind="rip">Long rip</button>
    <button class="g-tile" data-kind="squeak">Squeaky</button>
    <button class="g-tile" data-kind="mix" data-wet="1">Wet one</button>
  </div>
</div>`,
    css: `.cushion{width:min(70vw,280px);aspect-ratio:220/170;background:none;border:0;padding:0;cursor:pointer;touch-action:manipulation;filter:drop-shadow(0 12px 14px rgba(0,0,0,.3));transition:transform .12s}
.cushion.squash{transform:scaleY(.72) scaleX(1.1)}
.cushion:focus-visible{outline:3px solid var(--accent);outline-offset:6px;border-radius:24px}
.sounds{grid-template-columns:repeat(2,1fr);width:min(84vw,330px)}
.sounds .g-tile{font-size:17px}
.g-tile.on{background:var(--accent);color:var(--accent-fg)}`,
    js: `const cushion = document.getElementById("cushion");
const tiles = Array.from(document.querySelectorAll("[data-kind]"));
let style = { kind: "blast", wet: 0.3 };
async function toot(choice) {
  const s = choice || style;
  // A little different every time, so it never sounds canned.
  const options = { kind: s.kind, wet: Math.min(1, (s.wet || 0) + Math.random() * 0.3), pitch: 0.85 + Math.random() * 0.3, length: s.kind === "rip" ? 1.4 + Math.random() * 0.6 : 0.5 + Math.random() * 0.5 };
  cushion.classList.add("squash");
  G.vibrate(80);
  await G.play("fart", options);
  cushion.classList.remove("squash");
}
cushion.addEventListener("click", () => toot());
tiles.forEach((t) => t.addEventListener("click", () => {
  style = { kind: t.dataset.kind, wet: t.dataset.wet ? 0.8 : 0.3 };
  tiles.forEach((x) => x.classList.toggle("on", x === t));
  toot();
}));
G.onBump(() => toot());`,
  },
};

const dice: Starter = {
  kind: "dice, coin or random picker",
  matches:
    /\bdice\b|\bdie\b|\broll(ing)? (a|the|some)?\b|\bcoin\b|\bflip a\b|\bheads or tails\b|\brandom (number|name|pick)\b|\bpick a name\b|\bspinner\b|\bdecide for me\b/i,
  parts: {
    title: "Dice Roller",
    description: "Roll one or two dice: tap Roll or shake the phone.",
    emoji: "🎲",
    color: "#FF8A3D",
    uses: ["sound", "motion"],
    html: `<div class="g-screen">
  <h1 class="g-title">Dice Roller</h1>
  <div class="dice" id="dice" aria-live="polite"></div>
  <p class="g-say" id="total">Tap Roll or shake</p>
  <button class="g-big" id="roll">Roll</button>
  <div class="g-grid count">
    <button class="g-tile" data-n="1">One die</button>
    <button class="g-tile on" data-n="2">Two dice</button>
  </div>
</div>`,
    css: `.dice{display:flex;gap:18px;justify-content:center;margin:16px 0 10px;min-height:110px}
.die{width:104px;height:104px;border-radius:22px;background:#fff;box-shadow:0 8px 14px rgba(0,0,0,.25),inset 0 -6px 0 rgba(0,0,0,.08);display:grid;grid-template:repeat(3,1fr)/repeat(3,1fr);padding:14px;box-sizing:border-box}
.pip{width:18px;height:18px;border-radius:50%;background:#222;align-self:center;justify-self:center;visibility:hidden}
.pip.on{visibility:visible}
.count{grid-template-columns:repeat(2,1fr);width:min(84vw,330px)}
.count .g-tile{font-size:17px}
.g-tile.on{background:var(--accent);color:var(--accent-fg)}`,
    js: `const diceEl = document.getElementById("dice");
const totalEl = document.getElementById("total");
const counts = Array.from(document.querySelectorAll("[data-n]"));
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
let howMany = 2;
let rolling = false;
function draw(values) {
  diceEl.innerHTML = "";
  for (const v of values) {
    const d = document.createElement("div");
    d.className = "die";
    d.setAttribute("aria-label", "a " + v);
    for (let i = 0; i < 9; i++) {
      const p = document.createElement("span");
      p.className = "pip" + (PIPS[v].includes(i) ? " on" : "");
      d.appendChild(p);
    }
    diceEl.appendChild(d);
  }
}
async function roll() {
  if (rolling) return;
  rolling = true;
  G.play("drumroll", { length: 0.6 });
  for (let i = 0; i < 6; i++) {
    draw(Array.from({ length: howMany }, () => G.random(1, 6)));
    await G.wait(90);
  }
  const values = Array.from({ length: howMany }, () => G.random(1, 6));
  draw(values);
  Array.from(diceEl.children).forEach((d) => G.animate(d, "g-pop"));
  const total = values.reduce((a, b) => a + b, 0);
  totalEl.textContent = howMany === 1 ? "You rolled " + total : values.join(" + ") + " = " + total;
  G.play(values.length === 2 && values[0] === values[1] ? "tada" : "pop");
  rolling = false;
}
document.getElementById("roll").addEventListener("click", roll);
counts.forEach((b) => b.addEventListener("click", () => {
  howMany = Number(b.dataset.n);
  counts.forEach((x) => x.classList.toggle("on", x === b));
  draw(Array(howMany).fill(howMany === 1 ? 6 : 1).map((v, i) => (i === 0 ? v : 6)));
  totalEl.textContent = "Tap Roll or shake";
  G.play("click");
}));
G.onShake(roll);
draw([1, 6]);`,
  },
};

export const STARTERS: Starter[] = [eightBall, boardGame, quiz, soundboard, dice];

/** The starting point that fits a request, if one does. */
export function starterFor(request: string): Starter | undefined {
  return STARTERS.find((s) => s.matches.test(request));
}
