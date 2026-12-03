# Neato Ventures voice sales rep (POC)

A face-to-face AI sales rep for neatoventures.com, built on [Nuance Live](https://docs.nuancelabs.ai/) and deployed as a Cloudflare Worker. Visitors press **Start talking** and chat with "Mira" about Neato's products. Mira can steer an interested business owner to the free 30-minute discovery call.

![The page before a call](docs/screenshot.png)

## How it works

```
browser ──POST /api/nuance-token──► Worker ──(NUANCE_API_KEY)──► Nuance: POST /session-tokens
browser ──(single-use token)─────► Nuance ──► LiveKit room: persona video, audio, events
persona's backend ──tool call──► browser ──► Worker ──(VOTEL_API_KEY)──► Votel booking API
```

- `src/persona.ts` holds Mira's prompt (kept short, as Nuance requires), the full product knowledge base (sent as the backend's instructions) and the tool definitions. Edit this file to change what Mira says.
- `src/worker.ts` keeps the API keys server-side, mints tokens and proxies booking calls. It accepts requests only from its own page and applies a best-effort rate limit per IP.
- `src/main.ts` runs the call with `@nuancelabs/js-sdk`, shows the transcript and runs the tools.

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
npx wrangler secret put VOTEL_API_KEY    # optional, enables api booking mode
npm run deploy
```

Add keys as **Secrets** (with `wrangler secret put` or in the dashboard as type *Secret*), never as plain-text variables: secrets survive every deploy and stay hidden.

It deploys as a Worker with static assets: `https://neato-voice-poc.<your-subdomain>.workers.dev`.

**Cost warning:** anyone who has the URL can start calls, and every call uses your Nuance credits. The same-origin check and the rate limit only slow down casual abuse. For anything public, add Cloudflare Turnstile or Cloudflare Access, or a WAF rate-limiting rule.

## Scripts

- `npm run build`: builds the page into `dist/`
- `npm run typecheck`: type-checks the page and the Worker
- `npm run deploy`: builds and deploys
