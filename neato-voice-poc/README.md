# Neato Ventures voice sales rep (POC)

A face-to-face AI sales rep for neatoventures.com, deployed as a Cloudflare Worker. Visitors press **Start talking** and chat with "Mira" about Neato's products. Mira can steer an interested business owner to the free 30-minute discovery call.

The page runs Mira on either of two video-agent vendors, so you can compare them side by side: [Nuance Live](https://docs.nuancelabs.ai/) (the default) or [Tavus CVI](https://docs.tavus.io/). Pick one with the **Video agent** switch above the Start button, or open the page with `?vendor=tavus`. Both use the same script, product facts, transcript and booking tools; only the face, the voice and the AI behind them change.

![The page before a call](docs/screenshot.png)

## How it works

```
Nuance:  browser ──POST /api/nuance-token──► Worker ──(NUANCE_API_KEY)──► Nuance: POST /session-tokens
         browser ──(single-use token)─────► Nuance ──► LiveKit room: persona video, audio, events
Tavus:   browser ──POST /api/tavus-conversation──► Worker ──(TAVUS_API_KEY)──► Tavus: POST /v2/conversations
         browser ──(private room + meeting token)──► Daily room: Mira's video, audio, app messages
Both:    persona ──tool call──► browser ──► Worker ──(VOTEL_API_KEY)──► Votel booking API
```

- `src/persona.ts` holds Mira's prompt, the full product knowledge base and the tool definitions, for both vendors. Edit this file to change what Mira says.
- `src/worker.ts` keeps the API keys server-side, mints Nuance tokens, starts and ends Tavus conversations (with `src/tavus-api.ts`) and proxies booking calls. It accepts requests only from its own page and applies a best-effort rate limit per IP.
- `src/main.ts` runs the page: the vendor switch, the Nuance call (`@nuancelabs/js-sdk`), the transcript and the tools. `src/tavus-call.ts` runs a Tavus call with `@daily-co/daily-js`, loaded only when Tavus is picked.

### Booking: two modes

| Mode | When | What Mira does |
| --- | --- | --- |
| `link` | No `VOTEL_API_KEY` set | Shows the Votel booking page link on screen. |
| `api` | `VOTEL_API_KEY` set | Checks open times and books the "Neato Ventures Discovery Call" in Votel itself, after reading the booking back and getting a clear yes. |

API mode follows Votel's published API (`GET /api/scheduling/bookings/availability`, `POST /api/scheduling/bookings`) but has **not yet been tested against a live key**. Try one booking yourself before showing it to anyone.

### Nuance policy notes

- The knowledge base has **no phone numbers** in it. Nuance can end a session when the persona or a tool result contains a non-emergency phone number. Keep it that way when you edit `persona.ts`.
- Mira uses the photorealistic `mira` persona. To switch, set a `NUANCE_PERSONA_ID` variable to `sam` (illustrated) or `sonia` (3D-animated). Nuance overlays a small "AI" mark on every persona.
- The visitor's camera is off (`video.input.camera: false`). Only the microphone is used.
- Calls are capped at 10 minutes on the page. Nuance also applies your account's limits.

### Tavus notes

- **Setup is automatic.** On the first Tavus call after a deploy, the Worker creates the three booking tools in your Tavus account (or updates tools with the same names) and a PAL named like `Neato Mira POC (link) 1a2b3c4d5e` from `persona.ts`, then reuses it. After you edit `persona.ts`, the next call makes a new PAL; delete old ones in Tavus's PAL Maker if you like.
- **The face** is Tavus's stock face "Joyce" (`r4b03c679d42`). To try another, pick one in the PAL Maker's Face Library and set a `TAVUS_FACE_ID` variable. If your plan can't use a face, the call fails with a 400 from Tavus.
- **The AI** is Tavus's default LLM. To try another, set `TAVUS_LLM_MODEL` (for example `tavus-gpt-sol`).
- **The voice** is the face's own. To change it, set `TAVUS_VOICE_ID` to a Tavus voice ID (`v…`).
- **Manage Mira in Tavus instead:** set `TAVUS_PAL_ID` to a PAL's ID (`p…`, shown in the PAL Maker) and the app uses that PAL as it is: its face, voice, prompt and settings. Edits you make in the PAL Maker apply from the next call. The app attaches the booking tools to it if they're missing. Edits to `persona.ts` no longer reach Tavus while this is set, so keep the booking steps in that PAL's prompt (the generated PALs already have them).
- Tavus has one AI per call, so its prompt holds the whole knowledge base (about 2,500 tokens, under Tavus's 5,000-token guidance). Nuance splits it between the face's short prompt and a backend.
- Each call is a private room (meeting token, two participants), capped at 10 minutes. It ends on Tavus's side when the visitor hangs up or closes the tab, or 10 seconds after they leave.
- **Tuned for energy:** Tavus faces act out the prompt's mood, so the Tavus prompt adds an "upbeat, quick, enthusiastic" line. Mira answers with low turn-taking patience (quicker replies, may sometimes jump into a long pause), speaks up after a short silence (`idle_engagement: eager`), uses LLM temperature 0.8, and keeps Tavus's perception on so her expressions follow the visitor's tone. These live in `palLayers()` in `src/tavus-api.ts`.
- The visitor's camera stays off.

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars   # then put your keys in .dev.vars
npm run dev                      # http://localhost:8787
```

The microphone needs `https` or `localhost`.

## Deploy to Cloudflare

```bash
npx wrangler secret put NUANCE_API_KEY
npx wrangler secret put TAVUS_API_KEY    # enables the Tavus option
npx wrangler secret put VOTEL_API_KEY    # optional, enables api booking mode
npm run deploy
```

Add keys as **Secrets** (with `wrangler secret put` or in the dashboard as type *Secret*), never as plain-text variables: secrets survive every deploy and stay hidden.

It deploys as a Worker with static assets: `https://neato-voice-poc.<your-subdomain>.workers.dev`.

**Cost warning:** anyone who has the URL can start calls, and every call uses your Nuance or Tavus minutes. The same-origin check and the rate limit only slow down casual abuse. For anything public, add Cloudflare Turnstile or Cloudflare Access, or a WAF rate-limiting rule.

## Scripts

- `npm run build`: builds the page into `dist/`
- `npm run typecheck`: type-checks the page and the Worker
- `npm run deploy`: builds and deploys
