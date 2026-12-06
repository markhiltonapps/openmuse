# MetaMuse "Charm": product and hardware record (researched 2026-12-06)

Name check first: there is no company called "MetaMuse" behind this device. The product is **Muse Charm**, made and sold by **Meta Platforms** (Meta Lab / Reality Labs). "Muse" is Meta's personal AI agent, launched in September 2026 (its own site and blog are at muse.ai). Searches for "MetaMuse Charm" all resolve to Meta's Muse Charm. Everything below is about that product.

## 1. What is the Charm exactly, when was it announced and shipped, and who makes it?

### Takeaway
Muse Charm is a pocket or keychain gadget, not a pendant, pin or watch: a small square body with a 2-inch OLED touchscreen and a carry strap, built only for talking to Meta's Muse agent. Meta revealed it at Meta Connect on 23 September 2026. Orders opened through Muse chat on 1 December 2026, and it went on sale in Meta Lab stores on 3 December 2026 at $299, US only. Meta designs and sells it. Verizon supplies the 5G service. Qualcomm's chip is reported but Meta hasn't confirmed it. No contract manufacturer has been named.

### Cited Findings
- Meta describes it as "the first device built just for your Muse". It went on sale "through Muse earlier this week" and was "now available for purchase at Meta Lab stores" in a newsroom post dated 3 December 2026. — [Meta Newsroom, 2026-12-03](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- How it's carried, per Meta: "Keep it in your pocket, hang it from your wrist, or attach it to your bag or keychain" with the included carry strap. — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- One reviewer says it is "something you carry or hold, but never wear", unlike Meta's glasses. — [Yahoo Tech / Mashable syndication](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html)
- Inc. says it is "shaped like a chunky Apple Watch" and "keychain-sized". Other coverage compares it to an AirPods case and to a Tamagotchi. — [Inc., 2026-12-02](https://www.inc.com/kit-eaton/metas-muse-charm-costs-300-the-privacy-concerns-at-your-office-will-come-for-free/91445732); [VLSI Korea, 2026-10-12](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
- Zuckerberg revealed it at Meta Connect on 23 September 2026: "We packed the whole Muse experience, including the whole real-time voice and avatar stack, into something that fits on a keychain and is always available to talk to you." — [Tech Funding News, 2026-12-02](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/); [CNBC, 2026-12-01](https://www.cnbc.com/2026/12/01/meta-muse-charm-ai-agent-hardware.html); [Ars Technica, 2026-09](https://arstechnica.com/ai/2026/09/meta-puts-its-ai-assistant-on-a-keychain/)
- At Connect, Meta had built "only a handful of units" and hadn't settled the finish or the parts layout (Digital Trends, relayed by a third party). — [personalagentbench.com](https://personalagentbench.com/agents/muse/)
- US orders opened 1 December 2026 at $299, and store sales began 3 December. — [Tech Funding News](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/); [The Verge, 2026-12-01](https://www.theverge.com/tech/1037317/meta-muse-charm-ai-agent-gadget-price-release-date)
- At launch, the only way to buy one was to ask your Muse agent to order it in chat. Meta Lab stores followed on 3 December. — [Mashable via Yahoo](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html); [TechSpot, 2026-12-02](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html)
- The on-screen avatar can be set to several characters, including a Muse mascot called "Jolly" (Dezeen, relayed). — [personalagentbench.com](https://personalagentbench.com/agents/muse/); [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
- Muse itself (the agent) launched about 8 September 2026. Each user's agent runs on its own virtual machine in Meta's cloud. — [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/); [Nacionale, 2026-12-01, citing Meta's Muse announcement](https://www.nacionale.com/en/articles/is-meta-muse-charm-private-safe-data-camera-privacy)
- Andrew Bosworth (Meta CTO) promoted it, and Alan Dye is named as Reality Labs' chief design officer. On Bloomberg's Power On podcast (about 3 December), Meta executives said they plan a successor and a "constellation" of Muse devices, possibly including a watch or a phone-like device. — [Facebook video, Boz](https://www.facebook.com/boz/videos/meet-muse-charm-the-first-device-that-puts-your-muse-front-and-center-check-it-o/1113880051688623/); [Android Central via Yahoo](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html)
- Bloomberg's Mark Gurman had an exclusive early review. He called it "the clearest sign yet that dedicated AI devices could eventually take over much of what we do on our phones" (quoted by Mashable). — [Mashable via Yahoo](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html); [Bloomberg, 2026-12-01 (paywalled)](https://www.bloomberg.com/news/articles/2026-12-01/meta-muse-charm-review-299-ai-gadget-is-poised-to-rival-smartphone)

### Inferences
- "Wearable" is a stretch. It is a carried device with a lanyard or wrist strap, closer to a keychain Tamagotchi than to a watch or pin.
- Meta named it the "first device made just for Muse" and says a successor is planned, so Muse hardware will probably become a product line.

### Gaps
- No contract manufacturer (ODM) or assembly partner is named in any source I found.
- I couldn't read Bloomberg's full review because of the paywall, and the meta.com product page couldn't be scraped. Specs are taken from the Meta Newsroom and Help Center instead.

## 2. Hardware: microphones, speaker, screen, buttons, LEDs, haptics, camera, sensors, battery, charging, waterproofing, size, weight, materials

### Takeaway
Meta's confirmed hardware includes:
- a 2-inch OLED touchscreen
- one round button with a built-in fingerprint sensor (on and off, start talking, back, unlock)
- volume up and down buttons
- a 5 MP front camera and a 9 MP rear camera
- microphones and a built-in speaker
- USB-C charging
- a strap anchor
- up to 24 hours of battery life
- an IP54 rating (stated by The Verge and TechSpot)

There is no separate privacy or indicator light. Meta has not published weight, dimensions, materials, haptics, battery capacity or the chip. Qualcomm's Snapdragon Wear Elite is widely reported as the chip, but Meta's own spec lists don't confirm it.

### Cited Findings
- Meta's spec list:
  - 2-inch OLED screen
  - fingerprint sensor for unlocking
  - 5G, Wi-Fi and Bluetooth, "including audio connectivity to AI Glasses or earpods"
  - up to 24 hours of battery
  - front (5 MP) and back (9 MP) cameras
  - built-in speaker
  - included carry strap

  — [Meta Newsroom, 2026-12-03](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Controls, per Meta's Help Center:
  - "Round button": turn on, start a Muse interaction, or go back; its built-in fingerprint sensor locks and unlocks the screen
  - "Volume control" up and down buttons
  - front and rear cameras
  - "Microphones and speaker"
  - touchscreen (tap or swipe)
  - USB-C port on the bottom
  - strap anchor

  — [Meta Help Center: Muse Charm unboxing, controls and hardware](https://www.meta.com/en-gb/help/muse-charm/1841581116861280/)
- Power on is a 3-second hold of the round button. Power off or restart is round button plus volume down, then a swipe. — [Meta Help Center](https://www.meta.com/en-gb/help/muse-charm/1841581116861280/)
- In the box: a quick-start guide and a carry strap. "A USB-C charging cable is not included." — [Meta Help Center](https://www.meta.com/en-gb/help/muse-charm/1841581116861280/)
- Water and dust: IP54 splash and dust resistance, which covers light rain and spills but not being submerged. — [The Verge, 2026-12-01](https://www.theverge.com/tech/1037317/meta-muse-charm-ai-agent-gadget-price-release-date); [TechSpot](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html)
- Battery life: Meta's footnote says it "is dependent on various factors such as device settings, usage, age of battery, Bluetooth usage, and wireless conditions". — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Indicator light: "Muse Charm does not have a separate light to alert people nearby." A camera indicator appears on screen while a camera is on, and the Muse state on screen shows when the mic is open. — [Meta Help Center: use Muse Charm privately](https://www.meta.com/help/muse-charm/1852049812809117/)
- Motion sensing, inferred from Meta's own copy:
  - the avatar "tumbles when you flip it over"
  - a fidget spinner appears when you give the Charm a spin
  - games include pinball and a puzzle
  - Notes pauses when the device is "face down on a flat surface"

  — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/); [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- Cases and straps in Charcoal, Coral, Mint, Denim and Ivory are sold separately and arrive "early next year" (2027). — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Other descriptions of the body: "roughly the size of an AirPods case", "a square silver body". These are secondary sources and Meta hasn't published dimensions. — [The GenAI Magazine (search snippet)](https://thegenaimagazine.com/meta-muse-charm-ai-device); [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
- Chip: CNET says it is "powered by Qualcomm's Snapdragon Wear Elite chipset". VLSI Korea says Qualcomm confirmed this. — [CNET (snippet; full page not scrapeable)](https://www.cnet.com/tech/mobile/meta-muse-charm-pendant-smartwatch-hint/); [VLSI Korea, 2026-10-12](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
  - Contradicted in strength by DripWire, which lists the chip as a "Rumor — a single analyst report". — [thedripwire.com](https://thedripwire.com/devices/muse-charm/)
  - Meta's newsroom and Help Center don't name a chip.
- Qualcomm's published Snapdragon Wear Elite specs (MWC 2026, via VLSI Korea and TechieMag):
  - 3 nm process
  - a low-power eNPU plus a Hexagon NPU, with about 2B-parameter on-device inference at about 10 tokens/s
  - 5G, UWB and Bluetooth 6.0
  - 9 V fast charging

  These are the chip's capabilities, not confirmed Charm behaviour. — [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/); [Qualcomm product page](https://www.qualcomm.com/wearables/products/snapdragon-wear-elite-platform)
- Before launch, Bloomberg (relayed by The Verge) reported a "new operating system", a USB-C port, and that it "can recognise other Charms nearby". — [personalagentbench.com summary of The Verge/Bloomberg](https://personalagentbench.com/agents/muse/)
- It cannot make phone calls (Bloomberg, relayed). — [Tech Funding News](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/)
- A teardown is still missing. VLSI Korea's "teardown" (12 October 2026) says "no teardown exists yet". Its memory, PMIC, microphone and fingerprint-module parts are explicitly estimates. — [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)

### Inferences
- The flip, spin and face-down behaviours mean an accelerometer or IMU is almost certainly inside. Meta doesn't list one.
- "Microphones" (plural) in the Help Center points to a multi-mic array, but the count isn't published.
- A 5G radio, two cameras and an OLED in a keychain body is phone-class hardware. That fits the reported Snapdragon Wear Elite and the lack of a published weight.

### Gaps
- No official weight, dimensions, materials, battery capacity (mAh), charging time or charging wattage, and no haptics (vibration motor) were mentioned anywhere.
- No physical teardown (iFixit or similar) was found as of 2026-12-06.
- I found no FCC ID. A search for "Muse Charm FCC ID" returned only an unrelated "MUSE" headphone (FCC ID 2AJQ7MUSE, Quest USA). I didn't query the FCC database directly by Meta's grantee code, so the filing may exist under a model number I don't know.
- One reviewer reply on X asked whether it "still overheat[s] after 15 mins". That is an anecdote, not verified, so it is not reported as fact.

## 3. Connectivity: Bluetooth to a phone only, or its own Wi-Fi/LTE? Does it work without the phone? iPhone and Android?

### Takeaway
It works without a phone. It has its own 5G (Verizon), plus Wi-Fi and Bluetooth (Bluetooth includes audio out to Meta AI glasses or earbuds). A phone with the Muse app, iPhone or Android, is needed only for first-time setup. The agent runs in Meta's cloud, so the Charm needs a network (5G or Wi-Fi) to do anything useful with Muse.

### Cited Findings
- Meta: "Muse Charm runs on Verizon 5G and includes 12 months of wireless service ... And of course it also has Wi-Fi." The footnote says "US only in coverage areas. Paid plan required after 12 months." — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- "A phone with the Muse app installed is needed for initial setup, and it can be either an iOS or an Android device. After setup, the Charm no longer needs a phone nearby." — [TechSpot](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html); also [Tech Funding News](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/) and [The Verge](https://www.theverge.com/tech/1037317/meta-muse-charm-ai-agent-gadget-price-release-date) ("compatible with iPhone and Android")
- Bluetooth includes audio connectivity to Meta AI Glasses or earpods. — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Muse doesn't run on the device. Requests from the Charm are processed in the cloud, and each user's Muse runs on a dedicated VM in Meta's cloud. — [Nacionale, citing Meta's announcement and BGR](https://www.nacionale.com/en/articles/is-meta-muse-charm-private-safe-data-camera-privacy); [personalagentbench.com](https://personalagentbench.com/agents/muse/)
  - Contradicted by TechRadar's hands-on: a search snippet says "all the processing is done locally". The full article was behind a sign-up wall and I couldn't check it in context. Meta's own architecture (a cloud VM per user) conflicts with this. — [TechRadar, 2026-12-02 (snippet only)](https://www.techradar.com/ai-platforms-assistants/i-just-met-metas-muse-charm-this-pocket-sized-home-for-your-ai-avatar-is-fun-useful-and-not-at-all-weird)
- Muse is also on Wear OS and Apple Watch (since November 2026). The Charm isn't Meta's only wrist or on-body route. — [Android Central via Yahoo](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html)

### Inferences
- The likely split: voice capture, the avatar, games and perhaps wake or keyword handling run on the device, while reasoning and actions run in the cloud. "Processed locally" claims probably mean the UI and voice front end, not the agent.
- Without 5G or Wi-Fi it can't do agent work, so after month 12 it depends on the paid Verizon plan or on Wi-Fi.

### Gaps
- I found no statement on what, if anything, works fully offline (for example notes captured and synced later).
- 5G type (full 5G or 5G RedCap) isn't confirmed. RedCap appears only in an AI-generated Grok reply, which isn't counted as a source.

## 4. Price, subscription, availability by country, pre-order and shipping status (late 2026)

### Takeaway
It costs $299 in the US only, for ages 18+. It includes 12 months of Verizon 5G, after which a paid plan is required at a price Meta hasn't disclosed. It shipped and sold in early December 2026 as a limited "first run" while supplies last. There are no dates for other countries.

### Cited Findings
- "It's $299 and this first run is limited, so grab one while you can." Footnotes: "Muse Charm is for ages 18+ and available in the US." — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Price of the paid cellular plan after 12 months: "has not been disclosed". No launch dates are confirmed for other markets, including the UK and India. — [Tech Funding News](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/); [TechSpot](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html)
- Shipping: "started shipping in the US this week for $299 (availability and pricing outside the US are TBC)". — [Yahoo Tech](https://tech.yahoo.com/wearables/articles/metas-muse-charm-ai-wearable-224410137.html)
- Muse agent plans, as reported: a free tier (100M tokens a week) and $20 or $100 monthly plans. This is secondary and unverified against Meta. — [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
- The Muse agent itself launched in the UK on 24 November 2026, but the Charm hardware is still US only. — [The Verge (related link, 2026-11-24)](https://www.theverge.com/tech/1037317/meta-muse-charm-ai-agent-gadget-price-release-date)
- Cases and straps come in early 2027 and are sold separately. — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)

### Inferences
- The real cost of owning one is $299 plus an unknown monthly Verizon fee from month 13, plus a Muse plan if heavy use needs one.

### Gaps
- I found no official statement on whether the Charm needs a paid Muse plan or works on the free tier.
- No sales numbers are public. Executives only say it "performed well" (Android Central's paraphrase).

## 5. Privacy: always listening vs push-to-talk, recording indicator, on-device processing, data retention, consent

### Takeaway
Conversations are started by pressing the button: press the round fingerprint button, speak, and press again to close the mic. "Notes" (meeting capture) is a separate long-running recording mode. Its warnings to others are an on-screen cue, a timer and a start chime that can't be silenced, but there is no LED. Meta tells users to ask people nearby for consent first. The fingerprint template stays on the device. Everything else goes to the user's Muse VM in Meta's cloud. Meta says this data is kept out of its ad systems, and training on it can be switched off. Staff access is limited by policy, not technology, and Meta hasn't published a retention period for Charm audio, photos or notes.

### Cited Findings
- "Press the button with a built-in fingerprint sensor, say or show what you want, and your Muse handles it." — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- "To close the microphone during a Muse voice conversation, press the round button." The Muse state on screen shows when the mic is open. — [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- How Notes works:
  - It starts from an on-screen control or by saying "Start a note".
  - It shows "an active session cue and elapsed time".
  - "A chime will play when you start. This chime cannot be silenced with the volume setting."
  - It pauses when the Charm is locked or face down. "Silent mode is not a way to stop Notes."

  — [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- Consent guidance: "Tell people that you want to take Notes. Ask if they are comfortable ... If someone objects, do not start it. Keep Muse Charm face up." — [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- No LED: "Muse Charm does not have a separate light to alert people nearby. Do not assume that others can see your screen or know that a session is active." — [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- Cameras: "only capture an image when you ask Muse to take a photo or tap the screen to take one". — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- Fingerprint: the "unlock template never leaves the device". Meta doesn't collect it, and the source images are deleted after processing. A passcode is required before adding a fingerprint, and a factory reset erases local data. — [Meta Help Center](https://www.meta.com/help/muse-charm/1852049812809117/)
- Data use, per Meta:
  - Muse "doesn't share a person's conversations or the data in their VM with Meta's ad systems".
  - Conversations may be used for training after personal info is removed, and users can opt out.
  - Meta's blog says the current setup "does not prevent Meta from accessing data when necessary to support, secure or operate the service".
  - A "Muse Confidential VM" (encrypted so "not even Meta can access it") is promised but not launched. Reports say it may not cover voice or wearables at first.

  — [Nacionale, 2026-12-01, quoting Meta and muse.ai blog](https://www.nacionale.com/en/articles/is-meta-muse-charm-private-safe-data-camera-privacy)
- Retention: Meta "hasn't said how long recorded meeting audio is kept". — [TechSpot](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html); also [Nacionale](https://www.nacionale.com/en/articles/is-meta-muse-charm-private-safe-data-camera-privacy)
- Approvals: Meta says actions such as sending an email or making a purchase need the user's approval. — [Tech Funding News](https://techfundingnews.com/metas-muse-charm-3-things-to-know-about-its-299-pocket-sized-ai-agent/); [TechSpot](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html)
- Controversy around the Muse agent (not the Charm hardware itself):
  - Inc.'s Jason Aten reported Muse read his private Mac messages with access denied. Meta disputes this.
  - CNET reported Muse "quietly builds a profile on you".
  - A Reuters investigation (18 November 2026) reported early safety mishaps.
  - Meta suspended Muse chat sharing after sensitive documents turned up in shared chats.

  — [Inc., 2026-12-02](https://www.inc.com/kit-eaton/metas-muse-charm-costs-300-the-privacy-concerns-at-your-office-will-come-for-free/91445732); [Nacionale](https://www.nacionale.com/en/articles/is-meta-muse-charm-private-safe-data-camera-privacy); [TechSpot related link](https://www.techspot.com/news/114788-meta-muse-charm-299-pocket-ai-gadget-own.html)
- Inc. frames the Charm's "Meeting notes, taken for you" feature as an office-privacy concern. — [Inc.](https://www.inc.com/kit-eaton/metas-muse-charm-costs-300-the-privacy-concerns-at-your-office-will-come-for-free/91445732)

### Inferences
- Ordinary conversations look push-to-talk. "Start a note" being speakable suggests voice commands work at least during a session. Whether there's an always-on wake word on the Charm is unconfirmed. Meta's glasses do use "Hey Meta" or custom wake words, per a PCMag demo snippet.
- The protections for bystanders rely on the screen and a chime, with no hardware light. That is weaker than the LED on Meta's own glasses, and Meta's help text says so.

### Gaps
- No confirmed answer on whether the Charm has a wake word or always-on listening outside a session.
- No retention period for Charm audio, photos or Notes transcripts.
- Not yet known whether Confidential VM will cover the Charm.

## 6. Teardown, FCC filing, spec sheet or press photos showing the chip or design

### Takeaway
As of 2026-12-06 there is no physical teardown and I found no FCC filing. The best spec sheet is Meta's own newsroom list and Help Center. Official press photos exist in the Meta Newsroom's downloadable image set. The chip (Snapdragon Wear Elite) is from press reports, not Meta. Relevant for Neddy: Meta also publishes an open "Muse gadget" kit for hobby boards (ESP32, including Waveshare boards), and The Verge built a DIY Charm-like gadget on one.

### Cited Findings
- Press images: Meta Newsroom carousels ("Muse Charm on a keyring", "We Packed A Lot Into This Small Device", "Multiple Muse Charms") with a "Download all images" link. — [Meta Newsroom](https://about.fb.com/news/2026/12/meet-muse-charm-the-on-the-go-device-made-just-for-your-muse/)
- VLSI Korea, 12 October 2026: "no teardown exists yet". It lists only the Snapdragon Wear Elite as confirmed and everything else as estimates. — [VLSI Korea](https://www.vlsi.kr/en/meta-charm-teardown-every-chip-inside-en/)
- Meta hosts gadgets.muse.ai, showing how to build Muse gadgets from open-source hardware. The Verge's Sean Hollister built one, and the URL slug references a Waveshare ESP32 board. — [The Verge, 2026-12-01](https://www.theverge.com/tech/1037317/meta-muse-charm-ai-agent-gadget-price-release-date)
- Meta opened a kit on 2 October 2026 for small devices that pair with Muse. It covers hobby boards, not the Charm, and every gadget needs a token from Meta to pair. — [personalagentbench.com](https://personalagentbench.com/agents/muse/)
- A third-party guide shows `git clone https://github.com/facebookincubator/muse-gadget-sdk.git` with an `esp32` folder for a roughly $55 DIY "Muse Charm". — [Smart Alex (search snippet)](https://www.alexmoses.com.au/posts/build-your-own-meta-muse-charm-esp32/)
- HackerNoon: a DIY "Muse Charm" on an ESP32 stick measuring 48 × 24 × 15 mm, 20 g, $21. These are the DIY build's figures, not Meta's device. — [HackerNoon (snippet)](https://hackernoon.com/i-built-my-own-muse-charm-on-an-esp32-stick-one-fast-brain-one-slow-brain)

### Inferences
- Meta's own Charm is a phone-class standalone device (5G, cameras, reported Snapdragon). The official ESP32 gadget path is the closer architectural match to Neddy's ESP32-S3 watch: a thin client streaming to a cloud agent.

### Gaps
- FCC ID not found. A direct lookup through the FCC equipment-authorization database (Meta Platforms Technologies' grantee code) wasn't done in this pass.
- I found no iFixit or other physical teardown. The chip isn't confirmed by Meta. RAM, storage and battery capacity are unknown.
