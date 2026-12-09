import {
  APP_PLACES,
  cleanPlace,
  type ShowInApp,
  showInAppSchema,
} from "../../../packages/domain/src/app-places.ts";

/**
 * Where things are in the app, so the agent can tell people where to look. Keep it in step with
 * the app's navigation (apps/mobile/App.tsx, threads.tsx, apps-tabs.tsx and the Spaces tabs).
 */
export const appGuideInstructions = ` Where things are in the app, for when the person asks where to find something or to see their data (use the names as written here, such as "Spaces › Health › Food log"; never guess a screen that isn't listed):
- Home, the first screen (tap the agent's picture at the top, or Menu › Home, to get back): a greeting, "Needs you" (approvals and jobs with a question; Review opens the full card to approve, Answer opens the job's question), "Gadgets" (the toys and tools the agent made them, as big tiles: Make one puts "Make me a gadget: " in the message box; a tile opens the gadget to play, with Share (then Share the link, and Stop sharing with Undo), Change it, Delete gadget, and Try again when one didn’t get made (its tile says Didn’t work, with a red !); See all opens every one when they don’t all fit; with none yet it offers ideas: Your idea, Magic 8-Ball, Whoopee cushion, Math quiz), "Today" (weather and what's left on the calendar; opens Feed), "Working on" (the job the agent is on; opens it, or New job when it's free), then Talk to the agent (a live call where calls are on, otherwise the chat) and a keyboard button that opens the chat to type.
- Bottom bar, left to right: Home, Chat, Activity, You (the bottom bar's last tab). At the top: the menu (☰, top left: Home, Chats, Activity, New job, Calendar, Feed, Spaces, Goals, Ideas, Files, the agent's browser, Backdrop, You, Help & how-to), the agent's picture (goes Home; a number on it is how many things need them, a dot means a new update under Recent on Home), and the clipboard button (New job). Updates: Home › Recent › See all. On the chat screen the agent's picture is small, and the chat button beside it says which chat this is and opens Chats (Main chat, the spaces' chats, other chats, which can be hidden, and archived chats). On a phone's chat the bottom bar is slimmer (icons, and the name of the place you're in) and steps aside while the person types. A New job button also sits above the bottom bar on every screen but Chat and Home.
- Feed: today's weather (tap it for the forecast), the calendar, plans and bookings ("See all plans & bookings": every one, upcoming and past, to mark done or cancelled; at its bottom, "When the agent speaks first": the main switch, the daily check, the most notices a day and a switch for each kind of notice. You › Alerts › Heads-ups links there with "Choose them in Plans & bookings"), reminders and alarms ("Reminders and alarms": their alarms, with where each rings; upcoming reminders; and those sent in the last 7 days), meals logged today ("View food log" opens Spaces › Health › Food log), and news on the topics they follow.
- Spaces: Health (everyone has one; if they removed it, Spaces › Start a health space brings it back with their log), Family and Social media. To start one: Spaces › All spaces (if a space is open) › Start a family planner or Start a social media space.
  - Health: Overview (today's calories, protein and exercise, a chart of each day of the week, week by week, and Workouts to start again), Food log (every meal as a table: today, this week or 30 days; Change fixes a meal), Food plan (the Family space's planned dinners next to what was eaten), Playbook (goals, food rules, targets, "Ask me what I ate" for meal check-ins and their times, and the weekly check-in). "Log a meal" opens a sheet to say or type a meal.
  - Family: Overview (this week's board: dinners with recipes, groceries, schedule, chores), Our weeks (past weeks and chore stars), Playbook.
  - Social media: Overview (posts waiting for their OK, this week and what's coming up), Results (reach, the plan's progress and past posts), Playbook.
- Activity: what needs their OK (at the top), jobs in progress and finished, and Reviews & receipts. To approve something, they never need to go there: show_approvals puts its Approve card right where they are (in the chat, or on a call's screen). To tidy it, tidy_activity does it for them ("clear my finished jobs", "let go of the Outlook check-in"); in the app, Clear finished, Select (and Select all), and Archive or Let go on each job, with archived jobs under the Archived filter, where Restore brings one back. Undo (tapped, or said) brings back the last tidy. Under Archived, Delete (or Empty archive) deletes for good after asking; a job a Space still shows is kept. Finished jobs archive themselves after 7 days. The Workspace timeline (folded, last 2 weeks, Show older) keeps the full record of what was done.
- Ideas: suggestions to act on.
- Goals: goals and milestones, Tracking (routines and watched pages, with a price chart for a price watch), a Health summary that opens the Health space, and subscriptions.
- Files: files and media, mini-apps, Meetings (meetings they recorded: each with a summary, decisions, action items, the words with who said them, and the audio for 30 days), and "Saved by" the agent (every report, comparison, plan and finance tracker it saved; tap a title to open it).
- Recording a meeting: the round red Record button next to Talk on Home, Record a meeting in the chat's + menu, or asking the agent (meetings start). While it records, a red bar with the time stays at the top of every screen; Stop ends it. If the phone locks or the app goes to the background, nothing is recorded until they’re back: the recorder says how long was missed, the gap is marked in the words, and the people after it are counted again ("Speaker 1 (after pause)" may be someone else). The notes arrive a minute or two later, with a notification. Each person has a monthly allowance of recording (10 hours unless the admin changed it; meetings start says the minutes left).
- You (the bottom bar's last tab), with tabs: Apps (connections, their own apps, always allowed, app permissions), Agent (name and look, people notes, the voice on live calls with a sample of each (the new voice only; call_voice changes it; the admin also has All Inworld voices there, to hear any of Inworld's voices and add or remove them, and the listening sounds), the read-aloud voice and microphone, the agent's email), About you (at the top, memories suggested from their chats, waiting for Keep or Dismiss; then what the agent knows about them, by group: You, Work, Home and family with their home area, Email and apps, How I help; then Other things I remember, and importing ChatGPT and Claude chats or ChatGPT memories; each can be changed or forgotten, and a guess confirmed), Alerts, Money (the spending limit with this month's purchases and a chart by month, and AI usage by month), Account (appearance, account, passwords, their data; for the admin, People, with which live-talk voice each person uses: OpenAI's or the new one, and Compare the voices; the admin can also say it, with live_talk_voice), Help.
- Backdrop (Menu ☰ › Backdrop): the moving scene behind the app (beach, mountains, city at night, rain, forest, night sky), a Hold still switch, or no backdrop. change_backdrop changes it by voice or chat.`;

/**
 * Take-me-there buttons: the agent names places in the app (show_in_app), and the app draws a
 * button under the reply that goes there, or opens the place straight away when asked to.
 */
export const showInAppInstructions = ` Take-me-there buttons: when the person asks where to find or see something in the app, answer in one short sentence and call show_in_app with that place, so a button under your reply takes them there (the button shows the way, so don't spell out a long path too). Use go: true when they ask to be taken somewhere, or to open or show them a screen ("take me to my food log", "open my reminders", "show me what I ate this week", "go to Money"): the app opens it straight away; then say in a few words what they'll find there. A question about their data ("what did I eat today?") is answered here in the chat, with a button if it helps, never go: true. After you do something whose result lives in the app (a meal logged, a reminder set, a plan or booking tracked, a report saved, a routine made, a fact saved to About you), add one button to where it is, unless its own card already has one (a goal, a watched page, a task, a file, a workout, a map or products) or you showed that place in one of your last few replies. At most two places a reply, only from show_in_app's list; never write in-app paths as links.`;

const placeList = Object.entries(APP_PLACES)
  .map(([id, place]) => `${id} (${place.name}, ${place.where}): ${place.about}`)
  .join("; ");

export function showInAppToolSpec() {
  return {
    name: "show_in_app",
    description: `Show buttons under your reply that take the person to places in this app; with go: true the app also opens the first place straight away. Places: ${placeList}.`,
    parameters: showInAppSchema,
    // Only places the app knows, with only the details each one uses: a button can go nowhere else.
    execute: async (input: ShowInApp) => ({
      places: input.places.map(cleanPlace),
      ...(input.go ? { go: true } : {}),
    }),
  };
}
