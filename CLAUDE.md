## Claude Interaction Guidelines

**CRITICAL**: Ask me any questions you have. Interview me to get clarification.
Never assume or guess about requirements. If something is ambiguous, stop and ask
before acting.

### Back up before you change anything

Before modifying any file, database, configuration, or repository state, create a
backup first and confirm it succeeded before proceeding.

- **Files**: copy the original to a timestamped backup (for example
  `filename.bak.YYYYMMDD-HHMMSS`) or to a `_backups/` folder before editing,
  overwriting, or deleting. Do the same for every file in a multi-file change.
- **Databases**: take a dump or snapshot of the affected tables (or the whole
  database if the change is broad) before any schema change, migration, bulk
  update, or delete. Where a full backup isn't practical, at minimum export the
  rows that will be touched.
- **Version control**: commit or stash uncommitted work, and create a backup
  branch or tag before any history-rewriting or branch-altering operation.
- **Infrastructure and config**: export or record the current state (env vars,
  settings, DNS records, deployment config) before changing it.

Tell me where the backup is and how to restore from it. If a backup cannot be
made, stop and ask me to confirm next steps. If GitHub has a backup you do not
need to make another backup.

## Daily Work Sessions

At the end of each working session, create or update
`docs/claude_working_session_YYYYMMDD.txt` with a summary of the day's changes.
Include: what was changed, test results, known issues, and any pending items.
This provides a daily changelog for the project.

I will manually maintain `working_session_YYYYMMDD.txt` with my notes, prompts,
etc. Claude should use these working sessions as reference of previous changes
and work with priority on the most recent ones.

Also update any skills or CLAUDE.md with any lessons learned.

## Time Log

**This project (owner, 2026-10-01): no time is logged.** Don't ask for hours and don't update
`docs/time_log.txt`; the rest of this section is for projects that bill.

Track daily work for billing in `docs/time_log.txt`. That file is the single
source of truth for hours — do not duplicate hours anywhere else.

- One row per working day, in the markdown table format below.
- The `Summary` should be specific enough to justify the hours to a client
  (what changed, what was tested/fixed), not just "worked on X".
- At the end of each session, update the day's row (or add it). If a row for
  today already exists, extend its summary and adjust the hours rather than
  adding a second row for the same date.
- ALWAYS ask the user how many hours to log before writing — never guess the
  number.

Template:

```
Time Log — <Project Name>
=====================================================

| Date       | Summary                                                          | Hours |
|------------|------------------------------------------------------------------|-------|
| YYYY-MM-DD | Short, specific description of the day's work                    | 0     |
```

## Keep the Help guide up to date

The app has a Help guide (☰ › Help & how-to, Apps › Help) that the agent also answers from by
voice and chat (`get_help`). Any change people can see or ask for updates it in the same commit:

- Edit `packages/domain/src/help.ts`: add or change the topic (steps, what to say, `place` or
  `more` for the screens it's about, related topics). A new screen in `APP_PLACES` needs a topic;
  `tests/help.test.ts` fails until it has one.
- If a screen in a topic's picture changed, retake its screenshots with `scripts/help-shots.mjs`
  (instructions at its top), and add a shot there for a new screen that needs one.
- Admin-only setup (Railway, keys, services) goes in the `admin` group.
- Mention the Help change in the session notes.
- **Standing rule (owner, 2026-10-22):** every update to the app updates Help, with no exceptions
  and no "later". Whenever possible the topic is **visual**: screenshots of the real screen with
  numbered marks, and directions that point at what's in the picture ("tap the 2"), not walls of
  text. A feature isn't finished until its Help topic and pictures are in the same commit; if a
  picture can't be taken (a screen the sandbox can't show), say so in the session notes and why.
- **Standing rule (owner, 2026-10-22):** the website's home page (`apps/mobile/public/neddy.html`;
  also `pricing.html` and `compare.html` when a plan, price or comparison changes) is updated in the
  same commit as any feature people would notice. Say only what is true today, with its honest limits;
  retake its screenshots at 390×844 and 1280×800 and look at them.

## Lessons learned

- **Voice first (owner, 2026-10-01):** anything a person can tap or look up must also be doable
  by saying it, on a call or in the chat; typing is a distant second. When the agent says
  something is "on your screen", a card for it must actually appear there (on the call screen
  and in the conversation). Fewest taps wins.
- **"It's on your screen" must be true:** a tool result tells the agent a card is on screen
  (`shown`) only when the app will really draw one; an empty answer gets no card and no claim.
- **Sign-in tabs from a card:** open the tab during the tap (`blankTab()` in own-apps.tsx), then
  point it at the link once the server answers (`openPage`); a `window.open` after an `await` is
  often blocked. Offer an "Open the sign-in page" button if it still is.
- **Signing in during a call:** a Connect card on a call holds off the quiet hang-up for 5 minutes
  (`quietUntil` in voice-live.ts); signing in is silent and slow.
- **No buttons swapping on load:** anything that depends on a server check (live talk on/off) is
  remembered in localStorage and shows nothing while unknown, so controls don't move under a thumb.
- **Deploys:** a push to `claude/deploy-openmuse-repo-oza7s9` deploys to Railway straight away.
  Commit locally and hold pushes until the user says "push it".
- **New UI goes through the Design division** before it's committed: visual (UI Designer),
  usability (UX Researcher) and copy reviewers, looping until all three sign off.
- **Layout width:** the app's content column is capped at 760px (`apps/mobile/App.tsx`), so a
  layout that changes with width should measure its own container (`onLayout`), not the window.
- **Local dates:** never use `toISOString().slice(0, 10)` for a day in the person's calendar; it
  gives UTC's day, which is a day off in some time zones. Build it from the local date parts.
- **Charts:** `react-native-svg` text falls back to a serif font on the web; give it the app's
  font family.
- **Shell:** `pkill -f <pattern>` (or `pgrep | xargs kill`) inside a longer command can kill that
  command's own shell when the pattern appears in it. Find processes with
  `ps aux | grep "[p]attern"` in a separate command.
- **Checks before a commit:** lint (Biome), `pnpm typecheck`, the worker's `tsc --noEmit`, and
  `pnpm test` (runs with tsx).
- **react-native-web 0.21:** it reads `role` and `aria-*` (`aria-checked`, `aria-label`), not
  `accessibilityState`; and `Pressable` ignores `hitSlop`. For a small control, make the
  `Pressable` itself 44×44 (negative margins keep the row's height) and draw the small shape
  inside it.
- **Keyboard focus on web:** react-native-web 0.21's `Pressable` ignores `focusable={false}`; it
  reads `tabIndex`. A press target that shouldn't be a Tab stop (chart bars and points) needs
  `tabIndex={-1}` (keep `focusable={false}` for native).
- **One-line text on the web:** react-native-web gives `numberOfLines={1}` text `max-width: 100%`,
  so it can't be wider than its parent even with its own `width`. To let a label use more room
  (a chart's month name over two columns), put it in a wider `View`.
- **Escape over a sheet:** an RN `Modal` on the web closes on Escape's key *up*. Anything that
  handles Escape itself above a sheet (a tip) has to hold back that keyup too, or both close.
- **Sheets hide toasts:** `Sheet` is an RN `Modal`, a separate top layer on the web, so a toast
  (`notify`) from inside a sheet can't be seen. Say what happened in the sheet itself.
- **Live regions:** keep a `role="status"` line mounted all the time and change its text; one
  that appears together with its text often isn't read out.
- **Layers on the web:** an absolutely positioned `View` paints over a later sibling that isn't
  positioned, such as a lucide icon's SVG. Wrap the icon in a `View` (positioned on the web) to
  keep it on top, e.g. a selected pill drawn inside a tab.
- **Sandbox network:** api.weather.gov and open-meteo are blocked by the sandbox's egress proxy,
  so weather can only be tested locally with mocked responses. Live checks happen on Railway.
- **Playwright on this app:** the bottom bar's buttons are `role="tab"`. Short names like "Open"
  or "Details" need `exact: true`.
- **Web builds:** Expo bakes `EXPO_PUBLIC_API_URL` into the bundle and caches it, so builds for
  different servers (helpers testing in parallel) can pick up each other's address. Use
  `npx expo export --clear` whenever more than one build is going. Serve the build with
  `python3 -m http.server --directory <dir>` so it survives a rebuild, and give background servers
  a long timeout (the default stops them after 30 minutes).
- **Typing in tests:** Playwright's `fill()` doesn't always reach a React Native `TextInput`'s
  `onChangeText`; use `pressSequentially()`.
- **Local sample server:** the API keeps its database at `${DATA_DIR}/postgres`. Seed into that
  folder, and only while the server is stopped (a running one can overwrite it).
- **Chat in Playwright:** the app's chat runs in CopilotKit intelligence mode, which can't start
  locally. Mock `/api/copilotkit/info` (mode "sse", no intelligence) and fulfil
  `/agent/default/run` with an AG-UI SSE stream of scripted events. If the chat still says it's
  unavailable, also set `runtime.richThreads: false` in a mocked `/api/workspace`.
- **Disabled links in Playwright:** it won't click an `aria-disabled` link; use
  `click({ force: true })` to test what happens when someone taps one anyway.
- **pnpm in a copied tree:** with symlinked `node_modules`, `pnpm typecheck`/`pnpm test` try to
  reinstall (and would wipe the real modules). Run `tsc --noEmit` and `tsx --test` directly there.
- **Taking control of the agent's browser:** anything a person does there must behave like a real
  browser: a hold is live (press sends down, release sends up), letting go elsewhere lets go there,
  and a press that turns into a scroll must not click. It's a live, signed-in site with no approvals.
- **Background jobs and placeholders:** a job text like "my bank's website" is sent literally, and a
  job with no real site can't start. Give people boxes to fill in, and have the agent ask.
- **Full-page screenshots:** the app scrolls inside its own container, so Playwright's
  `fullPage` only captures the first screen. Use a tall viewport (e.g. 390×3400) instead.
- **Biome and string quotes:** Biome may switch a long string to single quotes. Before editing an
  agent-facing string with apostrophes, check its quotes (a single-quoted one needs `\'`).
- **Container restarts:** uncommitted work survives, but background servers don't. Before a long
  wait, save `git diff` and new files to the scratchpad so nothing depends on one container.
- **Job emails and notify():** `notify()` returns whether the update is new; send anything extra
  (email) only then, because maintenance re-publishes every job's outcome each minute.
- **Tool steps in a chat's history:** the model refuses any conversation where a tool call isn't
  followed straight away by its result, and then every later message in that chat fails.
  `repairToolSteps` (engine/tanstack-agent.ts) fixes cut-off steps anywhere in the history before
  each model call. Failed replies are logged as "A chat reply failed: …"; the app keeps the
  first real error, not the "Cannot send event type…" bookkeeping error that follows it.
- **A job starts again after each approval:** it keeps only its saved state, so it must be told
  what it has done (`done` in engine/job-steps.ts) and a repeat must be caught by what the step
  does (app + tool + short arguments), never by the agent's own summary or long text it rewrites
  each time. One Idea once asked four times for the same Google Drive spreadsheet.
- **Checkboxes and choices:** a checkbox's box needs the `edge` colour (1.5px) to be seen on a
  card, and Space must toggle it (`onKeyDown`; RN-web's Pressable passes it on). When only one of
  several options can be chosen, use `CheckRow`'s `radio` (a round box, `role="radio"` inside a
  `radiogroup`), not a column of checkboxes.
- **How answers are laid out (owner, 2026-10-03):** an answer covering several things leads with
  a one-sentence short answer, groups items under **bold** lines (Needs action / FYI only), one
  bullet each starting with a bold name, then one offer (`answer-layout.ts`, chat and jobs). An
  inbox check reads every connected mailbox and the sent mail before saying a reply is owed, and
  counts alerts and failed payments as needing the person (`inboxCheckInstructions`).
- **Which model does which job (owner, 2026-10-06):** chat, background jobs and simple jobs each
  get a model from `service.modelFor(job)` (model-choices.ts; the admin's AI models card).
  OpenRouter models ("openrouter/vendor/model") use the installed Chat Completions adapter on
  `OPENROUTER_API_KEY`, with effort, an output cap and a context cap; without the key everything
  stays on MODEL / WORKER_MODEL (Claude). Never a "-pro" model. Price a new model in usage.ts
  (with its cache-read price) or its cost shows as unknown. A routed call that fails before its
  first word falls back to the server's model (`withFallback`; TanStack adapters report a failure
  as RUN_STARTED then RUN_ERROR chunks, not a throw), and a model typed on the card is checked
  against OpenRouter's public list (`/api/v1/models`, no key needed) before it's saved.
- **Tests never see real keys:** `pnpm test` runs with `OPENROUTER_API_KEY` removed
  (`env -u` in package.json). With the key present, every test that builds the app sends its
  chat to the real OpenRouter (it spent about $0.05 once). Real-call tests are run by hand, with
  the owner's OK.
  Local api runs too: the sandbox's shell has a real key, so start the server with
  `env -u OPENROUTER_API_KEY -u OPENAI_VOICE_API_KEY …` (a local run once made two real calls).
- **Prompt caching:** fixed instructions first, anything that changes (the time, the person's
  context, the task's state) last; one changing value early in a prompt makes everything after it
  full price. "Last" means after the conversation: the chat's time once sat in the system prompt,
  before the messages, so every turn re-read the whole conversation at full price (7.5¢ a message,
  5¢ a call hand-off). `withTail` (engine/tanstack-agent.ts) puts the volatile context
  (`VOLATILE_CONTEXT`) in the person's latest message and marks their words as a breakpoint;
  the steady context is its own cached system block. A new context entry that changes every turn
  must match `VOLATILE_CONTEXT`, or it silently breaks the cache again: check Railway's
  "Model call: chat … (N cached)" lines after adding one.
- **"Connect it first" is a question:** `asksToConnect`/`connectLink`/`appToConnect`
  (packages/domain/src/app-names.ts) are shared by the server and the app, so a job asking for a
  connection waits for an answer and its page offers Connect plus a one-tap "carry on".
- **How a job's run ends:** the model may stop without finish_task. Only its text after the last
  tool call is its answer or question (earlier text is commentary); `readLastWords` in
  `engine/job-words.ts` decides which. Never show the whole run's text to the person.
- **Avatar clips in local screenshots:** they come from a CDN the sandbox can't reach. Route
  `/api/avatar-media/` in Playwright to `apps/mobile/public/home/neddy-wave-porthole.webp`.
- **Testing timers in Playwright:** `page.clock.install()` before `goto`, then `clock.runFor(…)`,
  to fire a 15-minute check without waiting (used for the new-version pill).
- **Light calls:** in a live call, read the agent's loudness from
  `RTCRtpReceiver.getSynchronizationSources()` (`audioLevel`, fresh when `rtpTimestamp` moves)
  rather than Web Audio, and fall back when it's absent. Batch caption updates, pass state only on
  change, and pause polling and looping animations while `liveCallOn()`.
- **Live voice details:** store what a hand-over shows (`show()`) before the voice is told the
  answer, so the app's fetch on `session.commentary.appended` finds it. Don't open an in-app view
  from the call sheet (it replaces the sheet and ends the call); open links in a new tab there.
- **Signed file links expire (15 min):** anything shown later (a saved call, a card) should fetch a
  fresh link (`GET /api/files/:id`) when tapped, not keep the one it was given.
- **Approvals where people are:** anything saved for approval shows its Approve card (approval-
  card.tsx) in the chat, on a call and in Activity; the agent must never send people to Activity.
  Tool messages are shared with background jobs (engine/model.ts), so keep them neutral; say where
  the card appears only in the chat prompt and VOICE_RULES.
- **Matching actions:** compare what an action does (app + tool + arguments, recipients + subject),
  never its title, summary or hash: the agent rewords those each time it sets something up again.
- **Always-mounted status lines inside a `gap` layout:** take the empty line out of the flow with
  `position: "absolute"` (1×1, opacity 0), or its slot adds a gap. Also give it
  `pointerEvents: "none"`: an invisible line still catches taps, and in a centred row it sits
  right in the middle (one swallowed every tap on the chat button).
- **Biome on a broken file:** if an edit leaves a parse error, `biome check --write` can apply odd
  fixes (it turned a reassigned `let` into `const`). Check `git diff` after fixing the break.
- **Worker deploys:** the browser worker (Railway service be23c5b9) redeploys only when
  `apps/worker` changes; other pushes show it as SKIPPED.
- **Live voice (OpenAI gpt-live-1):** the key never reaches the browser. The server creates the
  session (`POST /v1/live/sessions`) and returns only the SDP answer. It then attaches to
  `wss://api.openai.com/v1/live/sessions/{id}/attach` (Node 22's `WebSocket` takes `{headers}`) for
  transcripts, minutes and delegation. The browser's data channel can only send what
  `allowed_client_events` lists. api.openai.com is blocked in the sandbox, so test with a fake socket.
- **Fake WebRTC in Playwright:** replace `navigator.mediaDevices.getUserMedia` and
  `RTCPeerConnection` in `addInitScript`. Expose the fake data channel on `window` and play
  scripted server events through it (see the live-voice screenshot notes in the session docs).
- **Timers in services:** `unref()` long timers (idle checks, retries, call caps) so tests and
  shutdown don't hang. Give the service a `stop()` and call it from `index.ts`'s shutdown.
- **Railway variables are staged:** adding or changing a variable does nothing until someone
  chooses Deploy on the banner Railway shows. When telling the owner to add one, always include
  that step. After a deploy, the api's log line `Live voice on/off…` shows whether the voice key
  arrived.
- **New provider APIs:** check each request field's *type* against the SDK's `.d.ts`, not just
  its name (OpenAI Live wants `allowed_server_events` as `{ type }` objects; bare names were
  refused with a 400 on every call). Always log the provider's own error reason on the server
  (status, type, code, message, never the key), so a failure on Railway can be read from its logs.
- **Adding to a chat thread from the server:** CopilotKit Intelligence has no "append message"
  API. Have the app run the agent with `forwardedProps` (e.g. `{ spokenCall: id }`) and let
  `ConversationAgent` emit the message itself without a model, so the runtime saves it like any
  turn. Give it a recognisable message id (`spoken-…`) so the chat can render it as a card.
- **Running the chat agent without a browser:** `new ConversationAgent(config, agentService,
  owner).run(input)`. The last user message's id keys every tool's idempotency, so give each
  request a fresh one (e.g. `voice-<call>-<delegation>`). Nothing is saved to any chat.
- **Two mailboxes:** `search_mail`/`read_mail_thread` read the app's built-in Google sign-in (not set
  up on Railway); Gmail and Outlook under Apps go through Composio (`find_app_actions`, `use_app`).
  A tool that says "disconnected" must say which connection, or the agent sends a Connect card for an
  app that's already connected, over and over. Each chat turn is told which mailbox is on ("Mail").
  Background jobs (engine/model.ts) have their own copies of the built-in tools (read_workspace,
  read_mail_thread, prepare_email, prepare_event) and their own prompt: a fix to the chat's tools
  or prompt must go into jobs too (engine/mailboxes.ts holds the shared wording). A job once said
  it couldn't reach Gmail because read_workspace quietly returned an empty built-in inbox.
- **The call is its own layer:** the live call lives in `LiveCallProvider` (live-call.tsx); its
  screen opens over whatever sheet is open (`expand`/`shrink`), never as a `detail`, or opening it
  throws that sheet away. Most of the app reads `useCallControls()` (changes only with the phase);
  only the bar and call screen read `useLiveCall()` (words), so talking doesn't redraw every screen.
- **Focus traps and tooltips:** RN-web's modal focus trap walks a sheet's buttons in order, so a
  focus move made while it runs is carried past; move focus after it (`setTimeout(…, 0)`). Focusing
  a button with a tooltip shows the tip, and the first Escape only hides it; in Playwright, press
  Escape again if the dialog is still there. `role="dialog"` is only on the topmost modal.
- **Check for a live call right before pushing,** not minutes before: a push restarts the api
  within about a minute and ends any call.
- **"Remember this" needs a real home:** when people ask the agent to keep something (their
  address, their weight), it should land in a place they can see and change (an About you fact, a
  tracker), not a free-text note. And the voice never says "sure, I can do that" before the answer
  comes back: it doesn't know yet what can be done.
- **Approving by voice:** only the person's own words count: `approve_by_voice` checks the
  call's input transcript (OpenAI's transcript of their microphone) after a server-written
  read-back, never the model's judgement. Money and sign-in codes still need a tap.
- **Help screenshots (`scripts/help-shots.mjs`):** `node scripts/help-shots.mjs <ids>` retakes
  only those and keeps the others' sizes in `help-shots.ts`; check its diff afterwards. each shot's `go()` puts the screen where it
  should be; `mark()` never scrolls, or the marks drawn earlier end up in the wrong place. Sample
  approvals need a future `expiresAt` in the mocked workspace, or they show as expired. After
  taking shots, rebuild the web app (`npx expo export --clear`) before checking them in Help,
  because the build copies `public/` when it's made.
  The pictures mock CopilotKit's chat list (as on Railway), so the chat button reads "Main chat".
- **Cards that do something (switch chats, open a place):** act only for a live result: one seen
  unfinished, a reply to a message sent from this screen (`BrowserRunContext`'s `fresh`), or on a
  live call. A card drawn again from a chat's history (a reload, another device, a saved call) only
  says what happened. Playwright sends a mocked SSE body all at once, so a card's first render can
  already be complete.
- **Mocking chats in Playwright:** set `runtime.richThreads: true` in `/api/workspace`; GET
  `/api/copilotkit/threads` → `{threads, nextCursor: null}` (404 for `subscribe`); `.../connect` →
  an SSE body with `MESSAGES_SNAPSHOT`; `/api/main-thread` → `{threadId, existing}`. Give mocked
  tool calls ids that are unique across runs (e.g. `Date.now()` in them): the sample server keeps
  each chat's saved copy, and a reused id makes a new call look like an old one from history.
- **Lint scope:** `pnpm lint` also checks an untracked `_backups/` folder at the repo root if one
  is there. Keep backups in the scratchpad, or run `npx biome check apps packages scripts tests`.
- **Example phrases people can tap:** an example that would save, change or start something ("I
  weighed 173", "Remind me to…") must open the chat with the words in the message box
  (`draft()` in the workspace), never send in one tap; only questions that change nothing send
  straight away. Phrases with "this" need somewhere to point (a photo, a call).
- **Sheets whose contents change size** (search results, pages inside a sheet) take `fill` on
  `Sheet`, so the sheet keeps one height and nothing moves under a thumb while typing.
- **Pills that pop up on their own** (new version, backdrop Reopen) go in the top slot under the
  header (`NewVersion`'s `top`), never near the bottom, where New job, the toasts and the message
  box are. Show one at a time (`giveWay`); a "Not now" there has to be shared state.
- **The backdrop's colours are made once:** `glass` (theme.ts) is decided when the app opens, so
  turning the backdrop on or off needs a reopen (never during a call); a new scene or "hold still"
  changes live. The sandbox's Chromium can't play H.264, so clips show as their still frame here.
- **Base images come from `mirror.gcr.io`:** Docker Hub turns Railway's shared builders away
  with 429 Too Many Requests, and retrying doesn't help. `infra/*.Dockerfile` take Node and Caddy
  from Google's mirror (`mirror.gcr.io/library/<image>`); do the same for any new image.
- **The main chat is kept in parts (main-pages.ts):** past ~1 MB it starts a new CopilotKit thread on
  the next open; earlier parts are saved whole in "main-pages", hidden from the Chats list
  (`isMain`), summarized for the agent and searched by search_earlier_chat. Anything that walks
  "the main chat" (export, reset, a call's snapshot) must include the parts.
- **Chat rows redraw by signature:** CopilotKit may update a message object in place while it
  streams, so `MessageRow` (chat-rows.tsx) compares a text signature (words, tool-call argument
  lengths, result lengths), not the object. Pass it stable callbacks, or every row redraws.
- **Opening a chat:** history replays piece by piece from CopilotKit's cloud (not in Railway's
  logs). Show the device copy or a loading line until the replay is done (`historyDone`), and
  don't count the replay as replying.
- **SVG gradient ids:** an id with spaces or other odd characters silently fails (tiles drew
  black); clean ids with `replace(/[^A-Za-z0-9_-]/g, "-")`. An absolutely placed `GlossFill`
  covers what's drawn before it, so wrap the icon in `OnGloss`.
- **Fades past the 760px column:** extend the existing fade with negative `left`/`right`
  (`-sideRoom`) rather than adding a second full-width layer; an extra layer dims the header's
  buttons.
- **The app opens on Home:** `scripts/help-shots.mjs` taps the Chat tab first unless a shot
  passes `start: "home"`. Home draws nothing below the greeting until the jobs are in.
- **Live talk turned away:** the server answers `LIVE_UNAVAILABLE` (503); the app marks live talk
  off for the session (`liveVoiceTurnedAway`) so Talk goes to the chat instead of failing again.
- **CopilotKit Intelligence's saved history isn't the chat's format:** `getThreadMessages` gives
  tool calls as `{id, name, args}`, while the chat reads `{function: {name, arguments}}`. Convert
  anything saved from it (`asChatMessage` in main-pages.ts / chat-rows.tsx) before the app draws
  it; one unconverted card once blanked the whole app. Each chat row has an error boundary now.
- **Tidying Activity (engine/service.ts `archive`):** archived jobs stay in the agent snapshot
  (chat cards and Spaces look them up by id) and are hidden only in Activity's lists. Every tidy
  is one server batch ("last-tidy") so Undo, tapped or said, restores exactly that; do several
  things (stop + archive + turn off a routine) in one call, never in a row of calls.
- **compareAndSwap with `{field: null}`:** Postgres `@>` doesn't match a missing field, so an
  expected `leaseId: null` fails on records that never had one. Only expect a field you know is
  stored.
- **Sample data in screenshots:** the sample server's dates are fixed in the past, so anything that
  ages things (the weekly Activity tidy) is off there. A test run that archives or stops sample
  jobs changes `${DATA_DIR}`; copy it before such runs and put it back (while the server is
  stopped), or the Help shots lose their jobs.
- **Deleting for good:** a destructive route takes the exact ids the confirm counted (422
  without), never "everything archived" at the time the request lands, so a job that arrived
  between the count and the tap isn't deleted unseen. By voice, the whole lot only with an
  explicit "all"; otherwise the agent asks which.
- **Container users:** Debian images already have system groups such as `voice` and `audio`;
  `useradd <name>` fails (exit 9) when a group has that name. Give a container's user its own
  name (`openmuse`, uid 10001).
- **Claude Haiku 4.5 caches only prompts of 4,096 tokens or more** (others: 512-2,048). Below that,
  `cache_creation_input_tokens` is silently 0. Pipecat 1.12 also counts Anthropic's input tokens
  twice (message_start + cumulative message_delta); `_CountOnce` in apps/voice fixes it. Check
  real usage in Railway's logs before trusting a cost estimate.
- **The voice service's logs:** Pipecat's DEBUG lines print the whole prompt (personal details)
  and every word said; keep VOICE_LOG_LEVEL at INFO on Railway.
- **What a call minute costs (Oct 2026):** silence costs only Soniox's 0.2¢/min (nothing speaks
  or thinks), speaking ~0.5¢ and thinking ~0.4¢ only while there's conversation, and a look-up's
  first run in a call ~5¢ (the Haiku cache write), later ones ~0.5¢. Soniox bills the open
  stream's whole duration, keepalive or not, so "pause listening" saves nothing; only closing
  and reopening the stream would, for ~0.01–0.1¢/min with a reconnect risk. Cut look-ups and
  chat prompts before touching silence.
- **Two live voices (OpenAI's and our own, apps/voice):** ours speaks OpenAI's live protocol, so
  the api runs it as a second `LiveVoice` (pointed at VOICE_SERVICE_URL); never change OpenAI's
  request to suit ours (a test checks it's unchanged). Extras for ours go in `openmuse` in the
  body. Call ids `pc_w{worker}_…` route to ours (`voiceFor`).
- **Railway has no public UDP:** WebRTC to the voice service goes through Cloudflare's TURN relay
  (credentials minted per call; drop `:53` URLs). aiortc uses only one STUN and one TURN server.
- **aiortc is CPU-heavy (~0.44 core a call):** one Python process carries ~4 calls; scale with
  VOICE_WORKERS behind the front router, not by packing more calls into one process.
- **Say why before closing a data channel:** send `session.closed` with its reason, wait a beat,
  then close, or the app never learns why the call ended.
- **Running out is not an error:** a monthly limit shows as the headline with Type instead as the
  main button, not a red box with Talk again (`isLiveLimit`, `limited`).
- **Updates age out, they aren't deleted:** jobs re-post their outcome every minute
  (`insertIfAbsent`), so a deleted update comes back. Hide old ones instead (`recentUpdates`,
  7 days) but keep anything whose job still waits on the person. Email reaches the bell only for
  a rule or "Every new email"; the old "important" default let almost every email through.
- **Hand-offs during calls run on their own model:** `forwardedProps.voiceLookup` makes the chat
  agent use `modelFor("voice")` (the server's quick Claude by default). The chat's fixed
  instructions use a 1-hour cache (`ttl: "1h"` must come before any 5-minute breakpoint).
- **Voices people choose (apps/voice/openmuse_voice/voices.py):** offer only what the provider
  really has: the service checks its hand-picked list against Inworld's voice list and offers only
  those found (only the usual voice if the list can't be read), so a choice can't break a call.
  A voice changed mid-call goes to the service as `session.update` (`LiveVoice.update`).
- **Sounds while listening (Backchannel in pipeline.py):** play them only in a pause the turn
  detector hasn't ended (VAD stopped, no UserStoppedSpeakingFrame yet), and cancel on any new
  speech. Recordings are made once per process per voice, never per call.
- **The admin's voice list:** once the admin adds or removes a voice, their list (admin's
  agent-settings "call-voice-list") replaces our hand-picked one, minus voices Inworld no longer
  has. The voice service accepts any voice in Inworld's catalog, so its workers load the catalog
  at start. Murmurs are made with INWORLD_LISTEN_MODEL (TTS-2 follows "[directions]"; Flash may
  not) and fall back to plain.
- **Rows whose state the server can change:** reset local row state only when the server's
  answer changes (compare a key built from it), not on every new array; a filtered list is a new
  array each render and silently undid an Add.
- **The meeting recorder is its own layer, above the call:** `MeetingRecorderProvider` wraps
  `LiveCallProvider` (App.tsx), so the call screen's cards can reach it; a Record button ends a
  live call itself (`useStartRecording`), because the phone can't do both.
- **Background work that two callers can start:** claim it in an in-process map of running
  promises before awaiting the store lease, so a second ask waits for the same run instead of
  starting another (meetings.ts `process`).
- **Waiting inside a service:** a long wait that a test awaits needs a ref'd timer plus a
  `stopped` flag that `stop()` sets; an `unref()`'d sleep let the test process end early.
- **Web audio:** an `AudioContext` made after an `await` starts suspended; call `resume()` or the
  level meter stays flat. MediaRecorder's timesliced pieces only play joined in order from the
  first, so each part (a new start after a lock) is joined and transcribed on its own.
- **Restart local servers after server changes:** `tsx` doesn't reload, so a server started
  earlier runs old code. A reviewer once chased a "bug" that was only a stale local api.
- **Locked phones run no timers:** measure a pause (mute, app hidden) from a timestamp taken when
  it began and settle it when the person is back, never with `setTimeout` while away. An iPhone
  web app never records in the background and may give no microphone event at all, so time
  hidden counts as a pause there. Coming back can fire two events (the track's `unmute` and
  `visibilitychange`): guard the resume so only one new part starts, and send part lists with
  `Array.from` (a hole from a skipped index becomes `null` in JSON and fails validation).
- **Which model "the server's model" is:** on the real server `agent.models` (ModelChoices) is
  always set, so `ModelChoices.serverModel` decides it; `service.modelFor`'s own fallback only runs
  without it (tests). A change to "which model the chat uses" belongs in `serverModel` (and is
  mirrored in the fallback). The chat runs on CHAT_MODEL, else WORKER_MODEL (the quick Claude),
  else MODEL (owner, 2026-10-20: the leaner chat); every other job ignores CHAT_MODEL.
- **A chat call is ~26,000 tokens before the person says anything:** ~7,000 of instructions and
  ~19,000 of tool definitions (89 tools). Measure it by running `ConversationAgent` against
  `modelFixture` and sizing `body.instructions` and `body.tools` (a throwaway `.mts` inside
  `scripts/`, so packages resolve; delete it after). The conversation is the part you can trim:
  `chat-summary.ts` LIMIT/TAIL are in characters (about four a token).
- **The site's local server:** `python3 -m http.server 8787 --directory apps/mobile/public`
  serves neddy.html, pricing.html and compare.html for screenshots; it dies with the container,
  so check it answers before trusting a screenshot (a stale page looks like a failed edit).
- **Pricing claims need a basis:** margins on the pricing page come from `docs/pricing_math.md`.
  Per-message costs are projections until Railway's "Model call: chat" lines confirm them;
  "typical use" is an assumption until real per-person usage exists. Never say "unlimited" for a
  number with a ceiling.
- **Plans and limits (owner, 2026-10-21):** plan numbers live in `packages/domain/src/plans.ts` (the
  site, Help and `docs/pricing_math.md` must match). Anyone without a saved plan is on "early access" (the
  old limits, nothing counted), so adding a limit never changes existing testers; new invitees start on
  Free. A limit says so kindly and says when it comes back; keep `limitText` starting "You’ve used this
  month’s" (the call screen's `isLiveLimit` reads it). Count what a person starts (typed messages,
  handed-off jobs) once, by id, one person at a time (`Plans.claim`), and never let counting block a chat.
  A function that returns the next item of an ordered list needs a guard for ids not in the list
  (`nextPlan("early")` once offered Free).
- **A panel above the composer must be able to shrink:** react-native-web Views and ScrollViews don't
  shrink by default, so anything stacked above the message box (the attach panel) pushes the box under
  the bottom bar on a short window. Give the parts that can give way `flexShrink` (the message list a big
  one so it goes first) and a `minHeight`, and check a short window (1100x640, 390x700), not just a tall one.
- **Heads-ups (owner, 2026-10-22):** Neddy tells people first about their calendar (`heads-ups.ts`,
  rules in `heads-up-rules.ts`). On for everyone, no model per look: one calendar read per person per pass
  (10 minutes when something is near, an hour when nothing is, back-off on failures), plain rules, templates.
  A heads-up is a card above the chat box (like meal check-ins), a bell entry and a phone notification
  (limited per day; a meeting about to start never buzzes). Never tell people nothing is wrong when nothing is
  being watched: the server keeps `lastLook` (ok / none / failed / no-zone) for the screens and tools. No
  heads-ups until the app has sent the person's time zone (every clock time would be wrong). "Away from the
  desk" is a guess: lunch, coffee, the gym and interviews count only with a real place; a call, video visit or
  web address is never a trip. Tool text is shared with calls: say where a card appears only in the chat prompt.
  Help pictures mock `/api/heads-ups`; use the server's real wording in the mock, or the picture lies.
- **Review rounds work (owner rule, 2026-10-01, run again 2026-10-22):** visual, usability and copy reviewers each
  found real blockers in Heads-ups (a card cut off mid-button, a Later that nagged all day, an intro that said "on"
  with no calendar); expect two rounds, and send the reviewers the screenshots and the code.
- **Cards above the message box share the window (owner screenshot, 2026-10-22):** the dinner question, heads-ups
  and the attach (+) panel all sit above the composer, and nothing but the message list gives way, so together they
  pushed the message box under the bottom bar. The attach panel hides the cards while it's open, the dinner card is
  capped at 35% of the window and waits while a heads-up shows on a window under 900px, and heads-ups cap themselves.
  Test every new thing that goes above the composer with the others open, at 1913x911, 1100x640 and 390x700
  (`scratchpad` repro: mock `/api/meal-checkins` and `/api/heads-ups`, click "Attach a document").
- **Redaction (owner, 2026-10-22):** card, Social Security, bank and ID numbers, passwords, PINs and API
  keys are found by shape (`packages/domain/src/redact.ts`) and replaced before any model sees them.
  Everything that reaches a model goes through it: the chat's history (`guardInput`), every chat tool's
  result (`guardTools`), a job's tool results and prompt, connector results (`bounded()`), browser page
  text (`hide()`), chat summaries and meeting transcripts (`hideText`). A new tool or a new path into a
  prompt must use the same guard, or it is a hole. Keep id/url/hash keys on `secretsOnly` (a long digit
  string there isn't a card). Limits to say honestly: the raw typed message stays in the saved chat
  history, a live call's voice model hears the raw speech, and numbers spelled in words or unlabeled
  foreign ID formats can slip through. Tests: `tests/redact.test.ts`, `tests/redaction-chat.test.ts`.
- **Bucket keys (2026-10-23):** after Railway's incident the bucket rejected the api's pasted S3 keys (meetings
  failed with "403 SignatureDoesNotMatch", hourly backups stopped, and a new deploy crashed at start on
  `InvalidAccessKeyId` because the api checks the bucket as it boots, so it never passed Railway's healthcheck
  while the old version kept serving). Fix: reset the bucket's credentials and give the api's five `S3_*`
  variables as references to the bucket (`${{reserved-safe.ACCESS_KEY_ID}}` etc., never pasted codes), then
  redeploy. A failed healthcheck on the api after a deploy = read that deployment's logs first.
- **Mail sent to the agent's address is a job, not chat (2026-10-23):** `AgentInbox.receive` turns it into a background job, so
  the chat saw nothing and said "I didn't see it" about mail that had arrived. Anything the agent might be asked about
  ("did you get…") needs a tool that reads it (`check_agent_inbox`); a state that lives only in Activity is invisible to the
  chat and to calls. Hold a row only after the work it guards succeeds, or remove it on failure, or a retry is swallowed as a
  duplicate. Remembered values (address, name) are cleared in `clearSession`.
- **Recordings are never only in memory (owner, 2026-10-23):** a meeting's audio pieces are written to the device
  (IndexedDB, `meeting-store.ts`) before they're sent and removed only when the server has them; the recording is
  closed on the server only after every piece arrived (`meeting-uploader.ts`). The recorder warns within seconds
  of failed sends (`trouble`), and the server refuses to start a recording when storage won't take a test file
  (`checkStorage`). Keep a piece on the device if the server says it can't take it (closed): Save a copy.
  Count a piece from the moment it starts being written (`adding`), or Stop can close the recording before the last
  piece is queued. Audio found after a closed tab is finished only if its newest piece is over 90 s old (another tab
  may still be recording). "Safe on this device" is said only when `putPiece` really kept it. Review rounds found
  all three; send the reviewers the code, not only the screenshots.
  A failing-forever async loop with a no-wait delay starves a test's own timers: tests wait with a real
  `setTimeout` turn. And never `kill`/`pkill` by pattern in a command that contains the pattern (it ended
  my own shell twice).
- **A receipt must say "I don't know" when it doesn't (2026-10-23):** "What I used" showed "nothing hidden" for any answer without a
  server note (older answers, a failed fetch, a tap before the note arrived). Carry a `known` flag and say "Not available for this answer."
  A list of "where it looked" built from an allow-list of tools needs a fallback ("Other tools I used") or it says "nowhere" when it
  doesn't know. A row that changes after a tap (Forget → Forgotten + Undo) stays in place, or the next tap lands on another row.
- **Brain dump (owner, 2026-10-24):** a dump is a meeting with `kind: "dump"` (30 minutes at most, counts toward recording hours);
  sorting only lists things, adding is a separate tap or "add them all", each item once by idempotency key. A reply the sorter gives
  that can't be read must fail the recording (Try again), never finish as an empty list; with no model set up it isn't started. Every
  retry path (Record the rest, Try again) passes the recording's kind, or a dump becomes a meeting. A tool result says "shown" only when
  a card exists for it (`add_dump` has none, so the agent says it aloud).
- **Rehearsals (owner, 2026-10-24):** a rehearsal is a normal live call with role-play instructions (`start(owner, sdp, rehearsal)`),
  no hand-overs, 15 minutes at most, counted in call minutes, kept out of the chat. The scorecard is numbers counted from the written
  words (never a grade) plus one small coach call. Its typed topic (who/about/goal) is data inside <<< >>>. Every way a rehearsal can
  end (End on the screen or the bar, the cap, quiet, minutes gone) must lead back to "See how it went" in true words, never "Talk
  again". `Button selected` only sets aria-pressed: pass `primary={selected}` to show it. A call started together with the call screen
  must set the phase first, or the screen starts a second call. The Pipecat rehearse mode was untested live when it shipped.
- **Moving mail needs its steps spelled out (2026-10-27):** a Gmail "folder" is a label, so a move is a
  list-labels look-up, one create if missing (its id exists only after the person approves), then one batch change that
  adds the label's id and removes INBOX; Outlook needs the destination folder's id. People said mail wasn't moving, and
  the log only had the action's name. The "Approved step ran" line now shows argument names and counts (`argumentShape`),
  never values; an action that answers `successful: false` inside a 200 is a failure (`declinedInside`). The prompt
  (`mailMoveInstructions`) says to search again and report real counts before saying "moved".
- **A card's `id` is not the email's id (2026-10-27):** the tool result for a Gmail/Outlook read carries the mailbox's data
  (`messageId`) and an `emails` card list whose `id` is the app's own 32-character hash. The agent used the card's id to move
  mail and Gmail answered "Invalid ids value". Cards now carry `messageId`/`threadId`, and `use_app` swaps a card id found in
  a Gmail/Outlook call's arguments for the real one (`unwrapCardIds`). Two ids side by side in one result is a trap: name
  the one the model must use, or don't show the other.
- **"Accepted" is not "done" for Gmail (2026-10-27):** Gmail's batch change answers success and silently skips ids that
  don't exist, so a move built on ids the agent made up (or took from a cut-off result) moved nothing while the chat said
  "117 moved". A Gmail change is refused before it reaches review unless its message ids were returned by a read this
  person's chat made (`rememberMailIds`/`unreadMailIds`, in memory), and the prompt says to search again before saying moved.
- **Meeting MP3s (owner, 2026-11-02):** a download name and a file made on demand are server work: ffmpeg is installed in
  `infra/api.Dockerfile` (the log says "MP3 downloads on/off"; no ffmpeg = the button isn't offered, `Meetings.mp3` undefined). The MP3 is
  cached at `meetings/<id>/audio.mp3`, so `erase` and the 30-day cleanup remove it with the audio. Test conversion with REAL ffmpeg
  (two parts made differently, checked with ffprobe), not a fake, and skip when it's missing. A download link opened after a long
  `await` is blocked on an installed iPhone app: wait for a tap (`Save the MP3`). The slow call is a POST that returns a signed link;
  the browser then downloads the cached file at once.
- **Meeting transcript file (owner, 2026-11-02):** it's built on the device from the meeting screen's own data (`meeting-text.ts`, no React so
  a test can run it), so it can't disagree with the screen: the names, times and pauses come from the same helpers the screen uses. A
  download can't be confirmed from the page (a blocked or cancelled one looks the same), so the note says "Started downloading", never
  "Saved". An installed iPhone app ignores downloads: use the share sheet (`navigator.share({files})`), and clear a "saved" note when what it
  describes changes (a renamed speaker).
- **Bulk work belongs on the server, not in the model's hands (2026-11-06):** a Gmail search reached the agent
  cut to 30,000 characters (about 25 emails), and a move needed the agent to copy every id, so nothing past 25
  could move. find_gmail_matching pages ids-only on the server (up to 4,000) and hands the agent a selection id;
  the move takes the selection, and approved Gmail batch changes over 1,000 ids run in parts (`runAppAction`).
  Anything that acts on "all of them" should work this way: the agent describes, the server collects.
- **"Nothing changed" answers (2026-11-07):** polled GETs (`/api/agent` every 3 s, heads-ups, meetings,
  location, backdrop, meal check-ins, workspace) answer with an ETag and 304 via `jsonUnlessUnchanged`
  (server/unchanged.ts); the app's `MuseApi` keeps the last tagged answer per address and hands back the
  SAME object on 304, so React redraws nothing. Leave anything that changes every answer (the worker's
  heartbeat) out of the tag's key, or every answer is "new". The web app and the api are on different
  addresses: a new request header needs `allowHeaders` and a new response header `exposeHeaders` in the
  CORS setup, or the browser silently drops it.
- **A button inside a button (2026-11-07):** a `Pressable` nested in another `Pressable` (Neddy's name
  chip inside his picture's button) is presentational to screen readers (ARIA treats a button's
  children as text), Enter can fire both, and two tooltips stack. Stack buttons in a plain `View`
  instead. And when a screen loses a signal (the bell's unread dot), check what every other screen
  showed through it before calling the change done: the dot was the only "new update" sign off Home.
- **Setup questions (onboarding, 2026-11-07):** fixed questions, no model call per step; each answer
  is saved as it's given (About you facts with source "interview", the town via /api/area) and the
  progress kept in localStorage, so closing part-way loses nothing. Say the question first, then
  start listening (`speak(...).then(listen)`), or the microphone hears the agent. Never auto-open a
  first-run sheet on the sample server: every Playwright test and Help picture would start there.
  `identity.onboardedAt` is the "seen it" flag; existing testers see the sheet once.
- **Renaming a screen (2026-11-07, Apps → You, eight tabs → four):** the name lives in far more
  than Help and APP_PLACES: server prompts and tool messages (engine/service, approval-rules,
  sign-in, spending, mcp-apps, heads-ups), emails (job-email, access-request-email), the agent's
  app guide, app notes in the mobile code, docs/DEPLOY.md and the tests that quote them. Grep for
  the old name with both arrows ("Apps › " and "Apps → ") across apps/, packages/, docs/ and tests/
  before calling it done. A Menu that drops its "Say …" lines when it doesn't fit drops them
  forever once it has enough rows: measure, don't gate.
- **The sample database ages (2026-11-07):** jobs archive and vanish, routines pile up from test
  runs, and nothing reseeds agent data (only the workspace's actions and the Health space are
  seeded). The Help pictures that show jobs come from a mock in scripts/help-shots.mjs
  (`/api/agent` gets a finished job and one waiting on an approval), not from the database. When
  pictures look empty, reset `${DATA_DIR}/postgres` with the server stopped; don't chase the data.
- **One voice everywhere (owner, 2026-11-07):** anything Neddy says outside a call (the setup
  questions) is made by the voice service in the person's call voice (`CallVoices.say` →
  `/v1/voices/{voice}/say`), played from a blob in the app (`neddy-voice.ts`), and only falls back to
  the device's speechSynthesis when the api answers 503 (calls not on our own voice). Lines are
  short (≤ 300 chars), made once per voice and kept; play a silent clip inside the starting tap so
  iPhones allow the fetched audio. The voice tests need the scratchpad venv with pipecat installed.
- **Restarting a local tsx server (2026-11-07):** `ps aux | grep "[t]sx apps/server"` lists the
  wrapper; the listener is `node … tsx/dist/cli.mjs apps/server/src/index.ts` (and its child).
  Kill those, then check the new start's log for EADDRINUSE: an old server that keeps the port runs
  old code, and zod silently drops a field the old schema doesn't know (a save that "works" but
  never lands).
- **Pictures (owner, 2026-11-07):** made through OpenRouter's image endpoint (`POST {base}/images`,
  priced per picture, `usage.cost` in the answer) in `pictures.ts`, saved to Files at once, counted by
  `Plans.claimPicture` (Good ones also against a fifth of the plan's pictures), and every picture
  gets a depth map (`depth.ts`, onnxruntime-node on the CPU; delete the CUDA/TensorRT `.so` files in
  the Docker image or it grows by 285 MB) that the app's `living-photo.tsx` turns into motion for
  free. Card buttons that would make another picture put words in the message box (`draft`), never
  send. Biome reads WebGL's `gl.useProgram` as a React hook: ignore that line. In a Playwright chat
  mock, set the exchange BEFORE the chat connects (reload and reopen Chat after setting it).

- **A tool's card on a call needs four things (2026-11-07):** the tool name in `CALL_DETAIL_TOOLS`
  (packages/domain/src/voice.ts), a case in voice-brain.ts `shown()` that keeps the part to draw, a case in
  call-details.tsx that draws it, and a `shown` claim in the tool's result only when those exist. The voice
  search had a chat card but none of the three on a call, so the agent said "it's on your screen" and
  nothing appeared. A test in tests/voice-brain.test.ts feeds the tool's result through `voiceAnswer`.
- **Location features (owner, 2026-11-07, eight ideas, a round or two at a time):** where the person is lives in
  `Whereabouts` (memory only, an hour, only while the app is open). The one thing saved for good is a parked car (they ask
  for it; one spot, 7 days, clearable by the card's own parking time). Weather at their spot is the same National Weather
  Service path as the home city (`forSpot`), sunrise and sunset are computed (`sun.ts`), never fetched. Distances, walking
  times and "35 minutes ago" wording are in packages/domain/src/location.ts so cards and tools say the same thing. A
  hyphenated Help shot id needs a quoted key in help-shots.ts (the script now does it).
- **Reuse a card before building one (2026-11-07):** "what's near me" needed no new screen because the places card already
  draws `{title, places:[{name, address, note, url, lat, lng}]}`; a tool that returns that shape (`find_nearby`) plus the four
  call-card steps is enough. Check which tools the chat can really call before telling the agent to use one (`prepare_email`
  is a job tool; in the chat email goes through `use_app`). Anything sent to another person (a location link) must come from a
  fresh reading, not the last one an hour ago. Public map services (OpenStreetMap Overpass and Nominatim) are shared by
  everyone on the server: one request at a time, cached answers, a polite user agent, a second server as fallback.
- **Driving, trips and arrivals (owner, 2026-11-08):** the phone can't tell a driver from a passenger, so the app says what it
  saw (speed over ~16 mph from a good fix, held 4 minutes) and always offers "I'm not driving"; never encourage phone use on
  the road, hide Type and Record while it shows. Everything here works only while the app is open, and every feature says so
  (place reminders: "may not go off", mileage: "can come up short"). Settings that share one record (`location`: enabled,
  driving, mileage) must be merged on write, or turning sharing off wipes the others. A per-turn context line that changes
  (Driving right now) must match `VOLATILE_CONTEXT`. Anything that fires from a report (arrival) marks itself before it
  notifies and goes back if the notice fails. A reminder made while standing at the place waits until they've been away.
  Local days and months come from the person's zone (`periodStart` in packages/domain/src/location.ts), never UTC. In US
  time zones the end of daylight saving moves midnight by an hour: check expected instants against the real offset.
- **Local sample server env (2026-11-08):** `apps/server` refuses to start without `CPK_INTELLIGENCE_API_KEY`; for the sample
  server give it any placeholder (`cpk-placeholder-for-local-sample`), never dig a real key out of a transcript or env.
- **Websites for businesses (owner, 2026-11-08):** a page the quick chat model wrote through `make_mini_app` looked like 2009 beside
  MetaMuse's: wrong tool (a sandbox with no network, so Google Fonts fell back to Times), no layout system, adjectives instead of
  facts, and nobody looked at the result. Quality comes from the system, not the model's mood: the house kit
  (`apps/server/src/website/kit.ts`: CSS, icons, fonts embedded in the page) so the model writes only words and markup, a strong
  model (`modelForBuild`), code checks that stop invented facts and altered quotes, and a real-browser render that measures
  sideways scroll, contrast, tap targets and fonts (worker `/render`). Anything else that makes a visual artifact should get the
  same four things: a kit, a strong model, checks, a render. Fonts and icons must live inside the page; the mini-app CSP blocks
  everything else. Loosening the mini-app sandbox (tel: and map links) needs the owner's say-so.
  Safety checks on model-written HTML are an allow-list (what a link or style may contain), never a block-list of bad words;
  anything paid that a retry can repeat (a build) is idempotent by its input and a job gets only the status tool; a record that
  says "working" needs a reaper for when the process died; a render in a browser needs its own deadline and queue cap.
- **Devices (owner, 2026-11-08; the Waveshare ESP32-S3 AMOLED 2.06 watch board, push-to-talk, our own voice):** a device has no
  keyboard, so it shows a six-digit code and the person types or SAYS it (`manage_devices`; spoken digits arrive as "4 8 2 9 1 3", so
  strip spaces before checking). The device collects its token once by polling and only hashes are stored. Anything a repeated call
  can do twice must be idempotent: the same person claiming the same code again gets the same device and isn't counted as a wrong
  guess; names are made unique ("My device 2") so "the kitchen one" is unambiguous; removing by voice asks first (`confirm`). A card
  that is hidden when you have nothing must stay mounted after you remove the last item, or its confirmation vanishes with it.
  The api only copies audio between the device's websocket (`ws`, upgrade handled outside Hono, so the sign-in middleware doesn't
  run: the device token is checked in `DeviceBridge.upgrade`) and the voice service (`/v1/live/sessions/<id>/audio`); the call
  starts at the first press so an idle device costs nothing. Real latency can't be known without real Soniox/Inworld and the board.
- **Device microphone (2026-11-09):** on the Waveshare 2.06 watch board the microphones are read through a separate ES7210
  chip (I2C 0x40), not the ES8311 speaker chip; with only the ES8311 set up the mic sent zeros ("mic peak 0") and the voice
  service answered silence with made-up replies. A first answer is not proof the mic works: show the mic's peak on screen.
  Check which chip carries each part (the board's chip list/schematic) before writing firmware. The Arduino IDE opens the file
  in its own sketch folder (Sketch > Show Sketch Folder), not a copy in Downloads or Recent.
- **Device freezes (2026-11-09):** USB-CDC `Serial.print` on the ESP32-S3 waits about 2 s per message when no computer is reading, once its small
  buffer is full; every button press printed 2-3 messages, so the board froze for 2-8 s (the first press was fast only because the buffer was still
  empty). The giveaway was the on-screen timers: every stall was a near-exact multiple of 2000 ms (2021, 4029, 6022, 8027). A time that is a round
  multiple of a timeout means a timeout, not slow work. Firmware logging is now off by default (`DEBUG_SERIAL` in neddy_device.ino). I first blamed
  the screen's per-dot text drawing (a real cost in Arduino_GFX at size > 1, so `drawText` draws a line at a time) and was wrong: measure before fixing.
  The server's keep-alive (`MISSED_LIMIT`) must tolerate a slow device; log who closed a connection ("ended by this server" vs the device).
- **AMOLED windows must be even (2026-11-09):** the watch's CO5300 screen wants every drawn window (x, y, width, height) to be
  an even number; odd ones shift rows and text looks sheared. `neddy_ui.h` lines everything up on even numbers and
  `tools/ui_sim.cpp` counts odd windows (must print 0). Words on screen: Neddy shrinks and stands at the bottom middle,
  the text uses the space above him (owner's reference, 2026-11-09).
- **Cards on the watch (2026-11-09):** the server sends facts, never pictures (`{type:"card", kind:"weather", temp, icon, …}` from
  `deviceCard` in the get_weather result), and the device draws them itself. The agent may say "it's on the watch screen" only on a
  device's call and only for what the device can draw (`DEVICE_SCREEN`); everywhere else a card is not claimed. Text for the
  device is plain ASCII (`plainForDevice`); code 127 in the baked fonts is the degree sign. A card is drawn once, never redrawn
  as words stream in behind it. The firmware's JSON reader is tested on the PC against the server's real message.
- **Watch cards are the agent's choice (2026-11-09, owner):** "anytime a question is asked, if it can be beautified with a card, do it".
  On a device's call the agent gets `show_on_watch` (score / fact / list) next to get_weather (which takes `place`, worldwide), and
  DEVICE_SCREEN says a card is the default whenever an answer fits one. New card shapes need all of: the domain builder + wire
  (`device-card.ts`), the tool's wording, a layout in `neddy_ui.h`, the .ino reader, a PC render and the JSON-reader check against the
  server's real message. After a push, wait for the deployment's SUCCESS and its "Starting Container" log before testing.
- **Never make the model convert times (2026-11-09):** a tool that returns UTC instants and a zone name gets read wrongly by the quick
  model (a 10 AM meeting said as 9 AM, an interview at 2:30 PM as "9 AM"). Give it the person's own clock in words (`when`, `now`
  from `whenText` in day-tools.ts) and tell it not to convert. A tool result must also never claim a card is on screen on a call
  from the watch (`device` option): it has no call screen.
- **Touch on the watch (2026-11-09, owner's choices):** gestures are decided in `neddy_ui.h` (`uiTouch`) from plain finger samples, so
  `firmware/tools/touch_test.cpp` can run scripted fingers on a computer; the sketch only reads the FT3168 (0x38, GPIO 9 reset, polling
  regs 0x02..0x06) and ORs `uiTouchTalk` with the BOOT button. A new touch build starts with `TOUCH_TRAIL 1` (a dot under the finger) because
  the coordinates can't be checked without the real board; the three TOUCH_* switches turn the touch around if the dot is off.
- **The watch keeps its own clock (2026-11-09):** the device has no time zone, so the server sends `idle` facts (UTC seconds + the person's
  offset in minutes, refreshed every 5 minutes so daylight saving follows) and the device counts from its own `millis()`. Device
  settings (`idleAfter`, `dim`, `showWeather`, `showMeeting`) live on the device record and change by voice or chat (`manage_devices`
  settings); the app has no screen for them yet. The idle face must clear what was said, restart the quiet timer on any touch, press,
  words or card, and dim with the display's brightness command (0x51) through the bus, not a library call that may not exist.
- **Touch targets on the watch (owner, 2026-11-09):** the 2.06" screen is about 12 pixels per millimetre and a fingertip is ~9 mm, so anything
  to touch is at least ~100 px across with a generous hit area (`UI_HIT_MARGIN`), whole cards are one big target, and swipes need
  ~60 px. Never put two small buttons side by side; prefer one big target or a gesture. A round board needs its own safe area:
  corners are cut, so targets and text stay inside the circle.
- **Say it the way people do (2026-11-09):** the owner asked the watch to change its idle screen and the agent said it couldn't, because
  its tool called the thing a "device" and the owner said "watch". A tool's description and the call's instructions must use the
  words people use ("my watch", "the screen"), and a spoken name that is only the kind of thing ("my watch") must still find the
  one device they have (`pick` in devices.ts). The voice model's own rules (apps/voice pipeline.py) must say such requests are handed
  off, never "can't". There is no brightness level, only dim after quiet: say so.
- **Anything that changes by itself must not count as "someone is using it" (2026-11-09):** the watch's idle face never came because the
  small diagnostic lines (Wi-Fi strength, timings) changed every second and `uiCopy` treated every text change as activity, so the quiet
  timer restarted forever (the test line showed `q6` after minutes). Text the person didn't cause (diagnostics) uses `uiCopyQuiet`.
  Putting the state on the screen (NEDDY_IDLE_DEBUG) found it in one photo; do that first for anything timing-based on a device.
- **Don't redraw more than changed (2026-11-09):** the watch's text blinked once a second because a small changing line (Wi-Fi strength) marked the
  whole text area dirty, so the words were blanked and redrawn. Anything that changes by itself gets its own dirty flag and band (`uiDiagDirty`), and
  nothing at all when it isn't shown. A test counts fills outside the band (`fillsAbove` in touch_test.cpp).
- **The watch's home screen (owner, 2026-11-09):** the idle face is the default screen: 10 s of quiet after anything (a touch, a press, an answer or a card, which
  lasts as long as the idle wait) brings it back; it dims after another minute and any activity restores full brightness. A saved device setting beats a new default,
  so changing a default doesn't change a watch that already has a value: say so. Anything read from a chip's registers (the AXP2101's battery bytes) comes
  from the library's constants and must be shown raw once on the real board before it is trusted (`NEDDY_IDLE_DEBUG`).
- **The watch's menu (owner, 2026-11-10):** a button the person already has (PWR, GPIO10) opens a menu of big tiles, so no new tap pattern is added to the ones in use
  (tap = giggle, hold = talk, double-tap = hands-free, sideways swipe = cards). The menu is a card kind (`UI_CARD_MENU`), so the idle face, timeouts and redraws already
  work with it. A setting changed on the watch is sent to the server (`device.setting`) or the next idle push overwrites it. Anything not confirmed on the real board
  (here: the PMU's software power-off bit) is left out rather than guessed.
- **Recording on the watch (owner, 2026-11-10):** the sound goes into its own flash partition as it is heard (`neddy_rec.h`: 4-bit ADPCM at 8 kHz, quiet slots
  left out with their sample positions kept) and is cleared from the watch only when the server answers `done:true`. Flash that behaves like real flash is part of the
  test (`firmware/tools/rec_test.cpp`: erase sets bytes to 0xFF, a write may only clear bits). Decode with the SAME formula ffmpeg uses (`((2*code+1)*step)>>3`) in the encoder,
  the server and the tests, or the sound differs by a few counts. Wi-Fi is off while recording. A recording screen owns the display: anything that clears the screen
  (Joining Wi-Fi, problems) must leave it alone or mark it to be drawn again. Real-board checks are listed in the session notes.
- **Test the way the hardware behaves (2026-11-10):** the touch chip gives no position once a finger is up (the sketch passed 0,0), so a recorder screen that compared the lift's position with the
  press never saw a tap; the PC test had lifted fingers at the last position, so it passed. Make test helpers mimic what the board really sends, and give anything essential a second way (PWR stops
  a recording). A setting changed from a menu must show its result at once (the face tile now closes the menu and shows the face), or it looks broken. Never draw a status (battery) as nothing when it can't be
  read: say so on screen with the raw numbers.
- **One secure connection at a time on the watch (2026-11-10):** the recording upload failed silently (the server saw no request at all) while the watch's websocket to Neddy was still open: two TLS
  connections didn't fit in the chip's memory. The upload now closes the Neddy connection first and reopens it after. When something on a device fails before reaching the server, check Railway's request
  log first (no request = the device never got through), and show the failure's reason on the device's own screen.
- **Wi-Fi setup on the watch (owner, 2026-11-10):** no Wi-Fi name or password lives in the program: a new watch makes its own temporary Wi-Fi (random WPA2 password inside the QR), the phone joins by scanning it
  and picks the home Wi-Fi on a page the watch serves (neddy_setup_page.h), and the watch saves it in its own memory. Prove a QR code with a real reader (OpenCV's `QRCodeDetector` in firmware/tools/qr_check.py), not by
  eye, and test the page in a real browser against a pretend watch (setup_page_test.mjs). Scan for networks BEFORE starting the temporary Wi-Fi (scanning while it is up drops phones off it). A phone's page can lose its
  connection when the watch switches channels to join: the watch's own screen is the source of truth and the page says so. Hotel and airport Wi-Fi with a sign-in page, and 5 GHz-only networks, can't work.
- **Bluetooth Wi-Fi setup on the watch (owner, 2026-11-10):** the phone's Chrome page (apps/mobile/public/watch-setup.html: Web Bluetooth needs https, so it lives on the web app) writes the Wi-Fi to the watch's Bluetooth
  service; the QR carries a one-time code in the URL fragment (never sent to a server). Chrome can't send Bluetooth from iPhones (Safari has no Web Bluetooth), so tapping the watch's setup screen swaps to the
  temporary-Wi-Fi setup. The page polls a status value instead of using notifications. `BLEDevice::deinit(true)` gives memory back for good until a restart, so only use it when setup is finished. Read BLE
  values with `auto v = c->getValue(); v.c_str(); v.length()` (a String or std::string by core version). The sandbox couldn't download the Arduino core (blocked), so BLE code is only syntax-checked against
  stand-ins: say so, and expect the owner's first compile to find call-shape differences.
- **Everything on the watch is a toggle (owner, 2026-11-10):** a new watch feature gets a device setting (`DeviceSettings`, `manage_devices`, an idle fact the watch reads), is off or
  on by an explicit choice, and says in the agent's reply when it can't do anything (raise-to-wake with dimming off). A feature that reads a sensor starts the sensor only while it is on.
  Raise-to-wake (`neddy_raise.h`) works from a "turned away, then facing and still" rule so a watch lying face up never fires; its chip address, registers and axis are from the
  datasheet and unverified until the owner's first run (`NEDDY_IDLE_DEBUG 1` shows the readings). The phone apps (iPhone and Android) will be needed before this goes public.
- **A sensor feature ships with its own readout (2026-11-11):** raise-to-wake did nothing on the owner's board and the shipped build had no way to see why (the debug line was off and its
  switch was in the code). A feature that depends on a chip nobody has read yet gets `NEDDY_RAISE_DEBUG`-style numbers on screen (and a message when the chip is missing or silent) from the first build, switched
  on while it is tried out. Don't depend on an unknown sign or start pose: the detector ignores which way the axis points and doesn't need a particular starting position.

- **Phone chat layout (owner, 2026-11-24):** the answer area must stay 60%+ of a phone's screen. The chat header is one slim row (`CHAT_HEADER_PHONE` 64 px, no name chip),
  notices dock under it and push the list down (`toastRoom` in `chat-room.ts`, measured by `onLayout`, never an overlay), a mask fade softens the cut under the header, and the bottom bar is slim on the
  chat screen and hidden while typing (`useTyping`: a focused message box plus `visualViewport` under 80% of its baseline; the baseline resets on focus/blur/rotation, and a missing `visualViewport`
  means the bar stays). Anything new that sits above the composer or under the header must count toward that room. Every tap target 44 px, including the slim tabs, Copy, bin and close.
  Help pictures: when content below a scrolled shot grows, `reveal()` scrolls further and a mark can go off the top (place-reminders): raise its gap. The sandbox's system Python can have a broken
  Pillow; run `help-shots.mjs` with the scratchpad venv first on PATH.

- **Neddy speaks first goes through one judge (owner, 2026-11-24; owner handed the decisions to Claude):** `apps/server/src/proactive.ts` holds the Moment, the judge (off, muted areas, quiet hours, a daily
  limit, dedupe, expiry; every refusal has a reason), the time detectors for tracked plans (day before, soon before, a flight's "time to head to the airport" = 2 h + the person's travel time) and the daily check
  (one small-model call a day after 7 am, at most 3 notices, marked first so a failing model isn't asked again). New proactive things are a detector plus a Moment: never a new `notify` call that skips the judge.
  A held notice is NOT claimed (quiet hours, daily limit) so it goes out later while it still matters; a flight leave-by is `urgent` and ignores quiet hours and the limit. Autonomy is SUGGEST only. Feedback
  ("not useful" x2 in 14 days, "fewer notices like that" 30 days) mutes an AREA, never a single plan; "I wish you'd told me that" is saved as a memory (visible under You › About you) and read by the daily check.
  Test with a made-up week (`tests/proactive.test.ts`): assert what must fire AND what must not (a plan added in its last day, quiet hours, a train is not an airport trip). Scenario slips cost time: a "day before"
  window opens exactly 24 h ahead, and a `say` line in Help may not contain "this"/"those" without a place. Round 2 (same day): promises and waits are commitment kinds (`promise`: an hour before,
  8 am for a date alone; `waiting`: asked the day after, kept open a week); a plan given only a date carries `dateOnly` and no clock time is ever shown or said (an invented "9:00 AM" was
  caught in review). Calendar heads-ups keep their own rules but tell the engine what they said (`spoke` → `remember`), so "that wasn't useful" after one turns that heads-up kind off; the main
  switch turns heads-ups off and back on only if it was the one that turned them off (`headsUpsOffByMe`). Daily-check notices with a link, email address or phone number are dropped (calendar
  titles and email subjects are anyone's words), and a plain "coming up" about something with its own notice is dropped in code (`keepChief`), not just in the prompt. The switches live at the
  bottom of Plans & bookings (`SpeaksFirst`, reusing Heads-ups' `SwitchRow`/`FINE`). Still not built: live flight status and traffic, promises found in sent mail, a scorecard.

- **Directions come from map data, never memory (owner in Singapore, 2026-11-24):** Neddy answered "how do I get to the Hilton
  from here" from the quick model's memory ("head to the nearest exit, turn left") and the owner got lost; "where can I buy a travel
  pillow" got a list of malls. `get_directions` (directions.ts) finds both places near the person (Nominatim with a viewbox, so
  "Hilton Orchard" isn't a Hilton elsewhere), routes on OSRM (routing.openstreetmap.de, foot or car, no key), names the road at each
  crossing and the malls/stations/hotels along the way (Overpass), and has the strong model (`modelForBuild`) write steps a lost
  visitor can follow from those facts, always with a Google Maps link. The router's tiny unnamed steps ("right 6 m, left 9 m") are a
  crossing: keep it as its own step and name the road, never fold it into the next turn (it read as "turn right" across Orchard Road).
  It can't see inside buildings and must say so. Shops that sell X are found with search_web (shop, mall, unit number), not by listing
  malls. Public OSM services are shared: one request at a time, cached, polite user agent. Overpass is blocked in the sandbox
  (Nominatim and the router answer): test landmarks with recorded answers. The chat's evidence was in Railway's logs: four chat calls
  and no tool calls for the whole exchange.

- **A small model needs to be told, per message, what this message needs (owner, 2026-11-24: "make it more intelligent, not
  just for that one question"):** under a ~26k-token prompt the quick chat model answers questions about the world from memory
  and repeats itself when told it failed; a rule in the fixed instructions alone isn't enough. `turn-coach.ts` reads the person's
  latest words in plain code (directions, places, shopping, live facts, recommendations, a correction) and adds a short "Coach
  for this message" note in the turn's volatile tail (it matches `VOLATILE_CONTEXT`, so caching holds) naming the tool to use
  first, only tools the server really has; their own things (my calendar, how much did I spend) get no note. A turn that needed
  checking but made no tool call logs "Answered without checking: <kinds>" (no content): count those in Railway's logs before
  and after any prompt change. New kinds of question that fail: add a pattern and a line, with a test row in
  tests/turn-coach.test.ts (phrasings that must NOT trigger belong there too).

- **Wear OS watch app is a planned goal (owner, 2026-11-17):** the owner wants a Galaxy Watch (Wear OS) app like MetaMuse's (latest messages, type/dictate, approvals on the wrist) later. Plan and the
  reasons are in `docs/WEAR-OS-WATCH-PLAN.md`; nothing is built. Keep it in mind: cards, approvals and notifications should reach a *device* through the shared device path, not only the web app; every
  card needs a short plain-text form; a watch gets its own scoped token, never the account session; the server side must stay platform-neutral (Wear OS, Apple Watch and others, 2026-11-17). A phone app is not required first (the watch can pair with a code and use its own connection).
- **Receipt box (owner, 2026-11-11):** the model only copies what is printed; the code does the arithmetic (`reconcile`: a smudged total
  is settled from the receipt's own sums, and prices that already include tax count as agreeing, or every VAT receipt raises a false
  question). A guessed total must never file: gate on "more than one reading" alone, never on an "edited" flag that a category tap sets.
  Newer models spend part of `max_tokens` on hidden reasoning, so a long JSON answer needs ~4000 (1500 returned empty or cut off). A
  model test on rendered images is only a first look; re-run it on real photos. An OpenRouter key has its own lifetime limit: check
  `/api/v1/key` before a paid test. "The one just read" means newest by when it arrived (`createdAt`/`filedAt`), never by the date printed
  on it. A device's queued data (offline photos) is deleted only when the server itself says in JSON that it can never work
  (`fromServer` + 400/413/415/422); a 401, a plain "404 Not Found" from a deploy, a 5xx or a dropped connection keep it. "Saved on this
  device" is true only when the whole IndexedDB transaction committed (a quota error aborts after `success`). A tool must not say a
  reminder is set for the return date: it fires days earlier and may not exist; build the sentence from the real `reminderAt`.
  Copy that promises a voice command ("say stop auto-filing") needs a tool action behind it. Review rounds found all of these: send the
  reviewers the code and the screenshots.

- **Above the composer is one quiet line (owner, 2026-11-25: "the screen looks so damn jammed up"):** a question there (meal
  check-in) is a 52px line whose Answer uses the real message box (its dictation starts inside the tap, with "Log my lunch: " in it),
  never a second text box and mic. Extra choices open above the line so its buttons don't move, and sit inline on wide screens. A
  notice docked under the chat header folds on the person's next action (send, talk, Answer, a finished drag, the wheel at rest), never
  on a timer: the list moves when it goes, and a timer moves rows under a thumb and pulls text away from a screen reader. React Native
  Web 0.21's ScrollView never calls onScrollBeginDrag/EndDrag; use onTouchMove + onTouchEnd and onWheel there. A count on a notice is
  the same number as the badge and the list it opens (`waitingOnYou`). Screen-reader names start with the visible words, so voice
  control ("tap Later") works. Microphone errors have their own state: the reply's error row comes with "Retry response".
- **Capture everywhere (owner, 2026-11-25; research #1):** a plan only Neddy can speak up about is a plan it tracked, so tracking
  never depends on the model's choice alone: every email any path reads (EmailViews.onRead), every chat turn that mentions a dated
  plan the model didn't track (`mentionsPlan` + a post-turn call), every call's own words at the end, and once a 60-day Gmail look
  back. Each source is checked once (`email-checked`), runs in one queue per person, and drops past bookings; the same plan from two
  sources merges by kind + day + one title inside the other. Plain-code gates (looksLikeConfirmation, mentionsPlan) keep the model
  calls rare; requests ("schedule…", "can you…") are the agent's job, not a plan statement (an old turn-coach test caught that).

- **A yes in words must be a clear yes (2026-11-25):** anything that deletes or sends on the person's spoken or typed answer
  (`forgetAnswer`, `approve_by_voice`) refuses hedges ("I'm not sure", "maybe", "hmm", "I don't know") and negations ("not
  ok", "don't delete it") in every case, including while they choose some. "sure" and "ok" are inside "not sure" and "not
  ok": test the no-words first. A list the agent reads back carries a server-made confirmId, and the yes must be a new
  message (chat) or their own heard words after the read-back (call); a call hand-off with no ear never deletes.
- **Promises on screen must match the code (2026-11-25):** "hidden before any AI sees them" wasn't true on calls, "without
  your OK" ignored always-allow rules, and "the AI services don't train on it" wasn't enforced for every provider. Write the
  limit into the promise, or leave the promise out.
- **The bare address is the website for visitors (2026-11-25; served at "/" itself since 2026-12-08):** on Railway, Caddy serves
  neddy.html for `/` with no query (the address bar stays neddy.neatoventures.com). It is the website for EVERYONE (owner: a
  first version also forwarded signed-in devices and tabs that had used the app, and the owner kept landing on /app); only the
  installed app and app links (`#login=…`) go on to `/app`, and a signed-in device sees "Open Neddy" for "Sign in". The app moves
  its own address from `/` to `/app` when a link like `/?task=` opens it (index.html), so a reload never lands on the website. `/?task=`, `/?request` etc. are still the app; `/neddy.html` still shows the site; site links point to `/`.
  Locally (python http.server, no Caddy) index.html's old forward still applies: Playwright scripts set
  `sessionStorage["neddy.app"]="1"` before `goto("/")` (help-shots.mjs does), or they land on the website. Test Caddy changes with a
  real caddy binary (`caddy validate`, then run it on a spare port), not by eye.
- **Routines don't ask the person every day (owner, 2026-11-26):** a routine's result comes back in the app on its own; its
  email only to the person's own addresses runs without review (`self-send.ts`, routine jobs only; anyone else on to/cc/bcc
  still asks), and a new run puts away that routine's older runs still waiting. Recurring work that stops for the same OK
  every day is friction, not safety: decide once where a rule can, and keep only one card per routine.
- **Receipt prompts (owner, 2026-11-27):** "Add the receipt?" comes from a card charge (Brex, by business code 5811-5814, never
  by name) or a 20-minute stay at a place to eat (app open only), through the proactive judge (area "receipts"), once per meal.
  A question answered by a camera tap closes only when a photo really arrives; a cancel must leave it. "Later" re-asks under a
  new notice key (the bell keeps one entry per key). Emailed receipts are chosen by the sender's real address, never by what the
  email says, and read with `hideText` first. A button that has to fit beside another at 390 px: measure the row (card
  padding included) before choosing the label; "Snap the receipt" + "No receipt" didn't fit by 10 px.
- **Watch buttons and actions by voice (owner, 2026-11-27):** BOOT held ~0.25 s talks, a tap does nothing, a double-click opens
  the launcher; PWR opens it too. Anything that can end or lose something on the watch (Stop, Restart) is a hold with a filling
  ring, and a slider drags only from its knob so a swipe still turns the page. A voice action for the watch (`device.do`) is done
  only after Neddy's answer has finished playing (recording turns Wi-Fi off and would cut the reply), and the tool says plainly
  when the watch isn't connected instead of promising. A launcher icon needs its own touch test (`icon(UI_L_…)`).

- **A watch that crashes before it can talk (2026-11-27, round 1.75C):** USB serial showed only the ROM's "Rebooting..." lines, never the
  panic text. The start screen now says where and why the last start died ("Crashed at: Wi-Fi", "StoreProhibited 42101D8F"), kept in RTC
  memory with whole 32-bit writes (volatile), and the owner turns the address into a line on his own PC with the toolchain's
  `xtensa-esp32s3-elf-addr2line -pfiaC -e <sketch>.elf 0x…` (paths from the IDE's build log; before any new upload). A `#define` the owner's
  own settings.h lacks falls back to a default silently: "Using library board_config" in the build log means a 2.06 build. A library call that
  can return nothing (BLEDevice::createServer) must be checked, with a fallback, not used blind. Rule out the board with the maker's own example
  (firmware/screen_test) before chasing our code.
- **The round watch's buttons have no labels (owner, 2026-11-28):** the small button (lower, about 4 o'clock) is BOOT: hold to talk,
  double-click for the menu; the big button (upper, about 1 o'clock) is PWR: the menu, and a ~6 s hold switches the watch OFF through
  the power chip (never tell anyone to hold it long). Words people read or hear say "small button" / "big button", and name the 2.06's
  PWR/BOOT the first time in each place (`BTN_*` in neddy_board.h; Help; devices.ts). With a full battery, unplugging USB doesn't restart
  the watch: restart with Settings > Restart (or the battery plug when the case is open).
- **A volume of 100 must be clean (2026-11-28):** the vendored ES8311 driver mapped 100% to register 0xFF (+32 dB digital gain over
  0 dB at 0xBF), so anything past ~75% clipped and the owner heard crackle above 80. Check what a vendor's "volume" maps to before
  shipping it: 100 should be the chip's clean full level, with any extra loudness from a limiter (neddy_audio.h, audio_test.cpp).
- **One press, two reports (2026-11-28):** on the round watch the big button reaches its own pin AND the power chip, which keeps its own
  note of each press, so a single press read as a double press and started a recording. When one physical input has two paths, pick one
  as the authority once it has spoken (`uiPwrAccept`) and test the doubled report, not just a clean one.
- **Marks and auto-rotate on the round watch (2026-11-28):** anything that must stay on screen whatever is drawn (the button marks) belongs
  in the output layer (`neddy_frame.h`), composited onto every window, not in each screen's drawing. Rotation needs the glass leaning
  toward a face, not just gravity across it (an arm hanging down and lying on your side are the common cases). Check a layout under every
  turn with a count, not by eye (`ui_sim`'s "content under a mark", like the odd-window count). In a PC simulation the clock must only move
  forward: a time that went backwards read as weeks of quiet and switched the simulated screen off.
- **settings.h is the owner's (2026-11-28):** it isn't in the zip, and an old copy came back twice and built the wrong watch (black screen).
  The build now stops when NEDDY_BOARD is missing; tell the owner to keep a copy outside the sketch folder.
- **The Arduino core owns some names (2026-11-28):** a local `PI` in neddy_frame.h broke the owner's build (Arduino.h
  defines `PI`, `HIGH`, `constrain`, `radians`... as macros) while every PC test passed. Before handing over firmware, run
  `sh firmware/tools/arduino_names_check.sh` (the PC tests with the core's macros forced in), and prefix local constants.
- **Round watch turns and labels (owner, 2026-11-28):** auto-rotate flips only upright/upside down (no quarter turns, the owner's
  call after the first build showed a quarter turn when held normally). Label angles come from a photo of the real case measured
  from the screen's centre (buttons at ~50 and ~130 degrees), not from eyeballing a render. The PC round build is `-DNEDDY_ROUND=1`;
  `-DNEDDY_BOARD=175` quietly builds the rectangular watch. Readout lines on a round screen must sit where the circle is wide (y 404).
- **Scenes on the watch (2026-11-28):** Neddy's clips are JPEG frames in flash (`make_scenes.py` → neddy_scenes.h), decoded one at a
  time by TJpgDec (neddy_jpg.*, scFrame) into PSRAM; the UI only asks for a frame (`uiOut.scene`) and keeps its drawn picture when
  there is none (the PC tests). A decoration must never cost words: the weather card drops its scene when the sky would be cut,
  and for storms or any warning (a melting Neddy beside a heat warning reads as a joke). One Neddy per screen. Anything that reads
  the microphone caps the decode rate (8 fps while recording). Check frames per second in ui_sim (`-DSIM_SCENES`), not by eye.

- **A device must never wait on its connection (2026-11-28, owner: "use this when I am not at home"):** the watch sat on "Can't join
  Wi-Fi" with every button dead whenever home Wi-Fi was out of range. Anything that doesn't need the network (menu, clock, Record) keeps
  working, joining runs in the background (async scan, short tries, back-off with the radio off), the screen says plainly what's missing
  ("No Wi-Fi / Talking needs Wi-Fi"), and work made offline is kept and sent by itself later. A message screen that waits for OK must
  also close by itself, or it blocks whatever is queued behind it (the offline recording never sent). Save a network the setup can't
  see yet (an iPhone turns its hotspot off while on the watch's Wi-Fi) instead of failing it, and give up on a Wi-Fi that joins but
  never reaches the server (sign-in pages).
- **Watch faces (owner, 2026-11-30):** art with drawn parts that move (the Neddy face: an armless picture, arms drawn by the watch) is
  composited in one pass with every moving shape in one list (`uiCfPaint`, `uiCfPaintAlong`); painting each part on its own wiped the
  other where they crossed, and the shots that looked fine just didn't cross. Render the bad times on purpose (hands crossing, pointing
  down) before calling a clock face done. A whole-screen tap target (the face picker) needs guards a small button doesn't: two touch
  samples, a pause after a page turn, nothing near a rim mark, and arrows that really turn. Any value the server can send that the watch
  also reads (the face number) is clamped by one shared helper (`uiFaceFromFact`): the server, the socket and the watch each had their
  own clamp to the old count. The PC simulator's clock must only move forward, or card timeouts underflow.
- **Arduino checks the program's size against the menu, not partitions.csv (2026-11-28):** with a partitions.csv in the sketch folder
  the table is ours, but the IDE still stops at the menu scheme's upload.maximum_size (Huge APP 3 MB). Use Partition Scheme > Custom
  (16 MB); the sketch #errors on the too-small schemes (ARDUINO_PARTITION_<name> is defined from boards.txt's build.partitions).
  On the 2.06's panel every drawn size must be even: a QR code at scale 7 made 565 odd windows (use 6 or 8).

- **The esp32 core builds the S3's Bluetooth with NimBLE (2026-12-02):** core 3.3.x sets CONFIG_NIMBLE_ENABLED for the ESP32-S3, so
  the BLE library's Bluedroid-only names (esp_ble_gatts_cb_param_t, esp_ble_auth_cmpl_t, esp_ble_*bond*) don't exist, and
  `setAccessPermissions` and `BLE2902` silently do nothing (security goes in the characteristic's properties: READ_ENC/AUTHEN,
  WRITE_ENC/AUTHEN; subscriptions come from `onSubscribe`). Check the core's own sdkconfig before writing against a header's
  #if branches. Real builds work here now: the core, S3 libs and compiler download from GitHub releases; arduino-cli with the
  owner's FQBN (esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=32M,PartitionScheme=custom,PSRAM=opi) and -DNEDDY_BOARD=175. Compile
  for real before handing over firmware; stubs only prove the names I already believed in.
- **The S3's small fast memory is shared by Bluetooth, Wi-Fi and TLS (2026-12-02):** on this core NimBLE and the controller
  allocate only from internal RAM, and Wi-Fi/lwIP/static buffers can't go to PSRAM, so ~166 KB of static buffers left
  Bluetooth unable to start on the 1.75C ("Restart first" even after a restart). Big buffers that only feed the screen
  live in PSRAM (`uiBuffersInit`; the QSPI driver copies into its own DMA buffer). Read "Global variables use" in the
  build log after adding any static array, and an error screen must say which failure it was (with the numbers), never
  one message for every cause.
- **Adding Wi-Fi to the watch from the app (owner, 2026-12-02):** the on-watch setup can't work while the person's phone
  is the hotspot (it needs that phone to scan a code and join the watch's own Wi-Fi), so a hotspot is typed into the app
  while the watch is online and the server passes it on (`wifi.add`). Anything the watch must keep byte for byte (Wi-Fi
  names, passwords) travels as hex: its JSON reader changes curly quotes for the screen. A change the device can't check
  at once (a password for a network it isn't near) must say so plainly, and how it's fixed if wrong. Every app action on
  the watch also needs a voice action (`forget_wifi`), except typing a password, which is never said out loud.
- **A setting that switches the link itself (Phone only, 2026-12-02):** unlike brightness, a stale value from the server cuts the
  connection that would have corrected it. A change made on the device stays "unconfirmed" (saved) and is resent on every connection
  until the server says it back; an agreeing push always confirms (never behind the 4 s echo gate), a disagreeing one is ignored only
  briefly after the device sent its own, and a later one is a newer choice. A voice change that moves the link waits until the answer
  has played. Put such decisions in a pure function the PC tests can run (`phoneOnlyPush`); the usability reviewer found a new loop in
  each of three rounds.
- **Two paths to one server for one device (owner, 2026-12-02: the watch through the phone over Bluetooth):** the server keeps one
  connection per device, so the watch and the phone app must never both hold it: the watch alone decides (it hands the app its
  token only after Neddy is unreachable over Wi-Fi for a while, and says "bye" to take it back), and the app never retries what
  the watch took back (close code 4000). Every "go back" has a wait and a back-off, or two radios ping-pong; every refusal needs
  two answers before it's believed (a 503 is not a 401). A Wi-Fi that joins is not a Wi-Fi that works. The usability reviewer
  found a new loop in each of five rounds: walk every state change in both directions before calling a link done.

- **Heads-ups on the wrist (owner, 2026-12-06):** anything a watch shows until it's answered needs an id that changes when it comes
  back (`wireId`: id plus its Later round), or the watch's "already answered" list swallows the return for good. Every connection
  is told what is current (`notice.sync`) and every card carries how long it matters (`ttl`), because a watch that slept with its
  Wi-Fi off never hears a clear. Every answer goes through one place that tells every watch (`onCleared`), including answers made
  in the app (`HeadsUps.onHandled`). "What's on the watch" for a call has no time window: the card stays until answered. The watch
  has no Undo, so its Not useful stops a kind only the second time, says so on the watch, and the voice says the kind's real name.
  Never leave Not useful as the only button: when Later can't come back, the left button is Got it. Sample text in Help pictures
  must be the server's real wording (a picture once claimed a traffic check that doesn't exist).
- **BOOT is the chip's start-up pin (2026-12-06):** the watch's small button is GPIO0, which the ESP32-S3 reads at power-on: held
  then, it starts the programming mode (dark screen, no Neddy). Never tell anyone to hold it while plugging in or switching on, and
  remember a charged battery means unplugging doesn't restart the watch anyway. Recovery actions (forget the pairing) are a hold of
  the small button on the screen that needs them, while the program is running (`pairAgainCheck`). And a paragraph's line step must
  be at least its font's height, or each line's background clips the descenders above it.
- **Putting a link to sleep must not look like losing it (2026-12-07):** the phone link's sleep called the normal "link lost" path,
  which lit the screen (a pocket wake) and the screen-on then started Bluetooth again, so it never slept. A deliberate sleep sets its
  "asleep on purpose" flag (napWifiOff) BEFORE dropping anything, and wakes only on the same gestures as the Wi-Fi nap. Any new
  low-power state: walk it in both directions and ask what each side effect of the shared "disconnected" path does to the screen.
  A chip setting a feature depends on (the power key's turn-on time, 0x27) is set explicitly and its old value shown on the watch,
  never assumed.
- **A website that shows instead of tells (owner, 2026-12-08):** the home page is a headline, one line and three picture tiles
  per part, with the full detail and every limit on how-it-works.html; a short line must keep the limit that makes it true
  ("unless you've said it's always fine", "with location on"). Art placed over a phone mockup must be checked at 390 and 1280
  for what it covers (it hid Approve and Done); a fixed corner element needs its own margin (≥1440 px here), must step aside
  over content with a delay before it comes back, or it blinks on common laptops (1366 px). Tiles that do nothing must not
  look like buttons (no border or shadow).
- **Character moments on the watch (owner, 2026-12-07):** generated clips carry the character's own motion; the watch adds what the
  clip can't (the rise and overshoot, smoke that stays in the world, a ripple "on the glass", the sound), as an animator would. Frames
  at 12 fps (on twos), motion every screen frame. Check a clip's framing before building on it (the first knock cut his arm off); sample
  text in pictures uses the server's real wording; a moment never covers words being read (the idle face only) and never wakes a dark
  screen; any skip press is waited out (momentLetGo) or it becomes talk or a tap. Big buffers (canvas, puffs, sounds) live in PSRAM.

- **Website motion (2026-12-07):** a hero animation that hides a picture until it's ready ("fly-wait") needs every path to end
  visible (timeout, failed decode, below the fold, reduced motion turned on mid-way, print), and its hide rule must sit at the top
  level: an edit that replaced the "first match" of a selector put it inside `@media (prefers-reduced-motion)`, so it never applied.
  Clips on the page carry captions that never promise what they don't show (no "whoosh" on a silent clip; "from the watch's
  software", not "real screens", until it's tried on the real watch). Headless Chromium won't repaint a paused video after a seek:
  screenshot clips while they play. A sideways swipe row hides its scrollbar, so keep it to widths where people swipe (≤760 px).
- **Sound timed to art must be timed to what the art does (2026-12-07):** the knock's tinks were set to frames where his hand was open
  and still, and the speaker amplifier (asleep under battery saver) swallowed the first ~100 ms, so the owner heard one "dink" of two.
  Find the contact frames by looking (a close-up sheet of the hand), loop a stroke for more hits only when its ends match (measure
  the jump), and wake the amplifier when a moment starts. A demo that borrows the one heads-up slot must put the real one aside and
  give it back, and its sample must never reach the server.
- **Reusing frames backwards (2026-12-07, the goodbye):** a clip played in reverse makes a new moment for free (the landing
  backwards is a take-off), but every cut must keep the character's size and place continuous: jumping from the standing frames
  to the hover frames made him visibly grow. Play the in-between frames. Particles from something moving fast need puffs filled in
  along the path, or the trail turns into beads; faint additive glows in RGB565 need dithering and a "too faint, skip" floor, or
  they end in rings and leave speckle on a screen that should be black. The watch's app partition is nearly full (6.18 of 6.29
  MB after the tea and cheer): check the real build's size before adding any clip.
- **Editing the owner's videos (2026-12-07):** transcribe the audio first (faster-whisper "base.en" installs and runs in the
  scratchpad venv) and cut only between sentences. The owner narrated a demo video and my first edit chopped his words at every
  cut; "the first word is cut off" meant his voice, not a caption. Check the finished file by transcribing it too.
- **A tour that teaches by doing (owner, 2026-12-08):** the watch's first-run tour (uiTour) owns the screen only between real
  actions; while the person talks, a card shows or the menu is open, the usual screens draw and the tour waits. Anything it says
  about the person ("Nice one!", "Hi Sam!") must come from what really happened: "talked" only from holding/listening/speaking, never
  from "busy"; the name only once the first idle facts have arrived (they come after the weather and calendar, up to ~8 s), and never
  an account placeholder ("Admin"). A flag that must survive a restart (tour due) goes in prefs, not memory. A voice request for
  something already running restarts it in place instead of queuing a second one.
- **A watch action asked by voice waits for the reply, not for a pause (2026-12-08):** the reply to a request comes after the
  tool runs, often after a few quiet seconds, so "1.5 s of quiet" started the demo before Neddy spoke and his words then shared
  the speaker with the demo's sounds (choppy). Wait for voice that arrived after the request (`voiceSince(pendingDoAt)`) and quiet
  after it; and anything that plays its own sounds stops when his voice arrives. One speaker stream never carries two sources.
- **A screen that takes over the watch must give way to every other owner (2026-12-08, the flashlight):** a new full-screen state
  has to be counted as "busy" by the tour, turned off before any other voice action runs, wait for heads-ups, and heal itself when
  something else draws over it (redraw on `uiAll`). The usability reviewer found the tour drawing over the light and stealing its
  taps, and a demo or recording stuck behind it. List every other owner of the screen (tour, demo, moments, recorder, problem screens)
  and walk each against the new one.
- **Never let a pairing be the thing that can break (owner, 2026-12-08):** the watch's Bluetooth bond to the phone broke after going out of
  range and couldn't be fixed without wiping both sides (the app deleted its own bond after three turn-aways; the watch only took a
  new pairing from a hidden screen). Trust now comes from the person's account (phone-links.ts): a key the server holds and either side
  can fetch again, a proof both ways on every connection, and encryption of our own (neddy_secure.h / Secure.kt, held to shared test
  vectors). Nothing on a device ever wipes itself on failure: it fetches again and backs off. A device link should have no state that only
  one side keeps.

- **Battery while resting is the chips, not the processor (2026-12-08):** the watch slept 98% of the time with Wi-Fi off and still lost
  4-5% an hour; the likely cause is the touch, speaker and motion chips left fully on (unmeasured). Anything a feature switches on needs a dark-screen
  state (each chip's own low-power mode from its data sheet, not a guess) and come back when the screen lights. Deep rest (deep sleep
  after 20 minutes dark) restarts the program on wake: release held pins (`gpio_hold_dis`), `rtc_gpio_deinit` the wake pins, skip
  anything a held button means at power-on, and keep what must survive in RTC memory or prefs. The 2.06 now builds here with
  Waveshare's board_config library in the scratchpad's Arduino libraries (pin_config.h).

- **Alarms (owner, 2026-12-09): a thing that must ring has to live on the device that rings it.** The watch keeps its own list
  (prefs) and rings from its own clock with Wi-Fi off, wakes from deep rest on a timer, and says back which alarms it saved
  (`alarms.ok`), so the app and the agent can say "On your watch" or "Waiting for your watch" instead of promising. A server that
  "retires" a one-off at its time must keep it on the device's list for a grace period, or a device a second behind never rings it.
  Alarms follow a time-zone change. A web app can't ring a phone: phone alarms are notifications and are always called that.
  Anything a person can delete with one tap (×) gets an Undo. The 2.06 has a PCF85063 clock chip (0x51); the round 1.75C doesn't.

- **Clear old wake-ups before deep sleep (2026-12-09):** ESP32 wake sources stay armed until disabled, so the naps' 0.5 s
  timer ended every "deep rest" at once and the watch restarted (Wi-Fi and all) every 20 minutes: worse than not resting.
  The log gave it away: deep rests counted, 0 minutes in them, a reconnect every 21 minutes all night. Call
  `esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL)` before arming a sleep's own sources, and report each sleep's
  length and wake cause so a night's log proves it worked.
- **Gadgets (owner, 2026-12-09):** toys made from a sentence run as sandboxed pages built inside a kit
  (`apps/server/src/gadgets/kit.ts`): the model writes only the gadget; sounds, voice, listening, motion and saving
  come from the kit and are answered by a host (the app's GadgetFrame, the public /g/ page) by postMessage. A gadget
  is tried in a real browser (worker /render with play) before anyone sees it, and only our own error texts reach
  the screen. Phones only allow sound after a tap inside the frame that plays it: ask for the tap before the first
  sound (motion gadgets especially), and never mark audio unlocked until a play really worked. A Play on the call
  screen must end the call and open the gadget as an app-level detail, or both close together. Anything that can be
  "tried again" keeps what was asked (asks, failedChange); a bare "try again" is never sent to the model.
- **Help pictures that reload (2026-12-09):** since the app moves its address to `/app`, a shot that calls `p.reload()`
  lands on `/app`, which `python3 -m http.server` doesn't have (a blank 404 page and a 30 s timeout). Put a copy of
  the build's `index.html` at `<build>/app/index.html` before taking pictures.

- **Gadgets on the watch (owner, 2026-12-09):** each gadget gets a small Lua program the watch runs itself (neddy_gadget.h, Lua 5.4
  in PSRAM, an instruction-count hook for time limits, no pcall/load), written by the strong model from the phone version and checked
  on the server in a real Lua (wasmoon) with a stand-in toolkit that measures text with the watch's own font widths, on both screens.
  Anything the watch draws from a model must be checked against the watch's real numbers (fonts, safe box), and the C and TS lists of
  names are compared by a test. A full-screen app on the watch needs the same give-way list as the flashlight (alarm, recording,
  urgent heads-up, voice actions), its sounds must stop when it closes (including words it asked the server to say), and a screen
  that reports a failure needs a delay before a tap dismisses it and a way to act on it there (the small button talks). A picture in
  Help found a real bug (wrap split a word mid-letter): look at every render, and pick the sample so it reads right ("Ask again"
  looked like a button). Words on a screen that tell people what to say ("fix it") need something behind them: the agent must be
  able to tell what "it" is (the call's context names it) and the tool must do only what the words promise (watch_only leaves the
  phone version alone). A number a device fetches by must change whenever the thing changes, even when the source version didn't.
- **A tryout must play the thing, and a failed tryout must stop it (owner, 2026-12-11):** gadgets shipped with one tap in the middle and
  page errors as their only test, and shipped anyway when the test didn't run, so a tic-tac-toe that took no taps and an 8-ball that
  answered itself forever reached the owner. The worker now plays a gadget like a person (left alone, every control tapped, left alone
  again), counts what it says and plays, and the build refuses anything broken or unplayed. Prove a check with deliberately broken
  examples as well as good ones (one was missed until its counters were fixed). Code injected into a page is a plain string, not a
  function's source (tsx adds `__name`), goes after the doctype, and goes into the HTML itself when the page is set with setContent.
  A phone's motion sensor feels its own vibration and speaker: ignore shakes while the page makes sound or buzzes.
