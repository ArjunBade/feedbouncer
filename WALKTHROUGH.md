# FeedBouncer — the walkthrough

Read this once and you can explain every part of the project, answer judge questions, and run the demo.
It also tells you plainly what has been proven to work and what has not, so you never claim something
that falls over on stage.

---

## 1. The pitch (30 seconds)

> "FeedBouncer lets you filter your feed in plain English. You type *hide One Piece spoilers* or *hide rage
> bait*. Cloud Gemini with Google Search compiles that rule **once** — it looks up what this week's
> spoilers even are. Then Gemini Nano, running **on your device**, checks every post against it. Your feed
> never leaves your browser. Same rules also silence spoiler notifications on your Android phone."

The one line to repeat everywhere:

> **Cloud = knowledge, once per rule. Device = volume, every post.**

Why that split is the right one:

- Knowing that "Elbaf" is a One Piece spoiler *this week* needs fresh world knowledge → cloud + search.
- Reading every post you scroll past is thousands of calls a day and deeply private → on-device.
- Each side only gets the data it needs. The cloud sees one sentence you typed. The device sees the feed.

---

## 2. What happens when you add a rule

1. You type `hide One Piece spoilers` in the rule editor (`extension/src/rules/main.ts`).
2. The page messages the **offscreen engine** (`extension/src/offscreen/engine.ts`, `saveRule`).
3. The engine calls the **compiler** (`models.ts`, `compile`): a cloud Gemini model with the Google Search
   tool. The prompt contains only your rule text.
4. Gemini answers with JSON: a rule **type** (spoiler / topic / mood), up to 30 **keywords**, up to 30
   **entities** (names, chapter numbers), 5 example posts to hide, 5 to keep, and a one-line **summary**.
   We parse and validate it (`shared/prompts.ts`, `parseCompiled`) — bad JSON is rejected, lists are capped.
5. If Gemini searched, the response includes Google's "search suggestions" HTML. Google requires showing
   it next to the grounded result, so the rule card renders it (inside a shadow root).
6. The rule is saved: to **Firestore** if you are signed in (so your phone gets it), otherwise locally.
7. The rule's `version` goes up. Every open tab is told "rules changed" and re-checks what is on screen.

Spoiler rules are recompiled every 3 days, others every 30, because spoilers go stale.

## 3. What happens when you scroll

1. A **content script** runs on X / Reddit / YouTube. A per-site **adapter** (`content/adapters/`) finds
   posts and pulls out id, author and text using CSS selectors. Selectors are data from Remote Config.
2. The **watcher** (`content/watcher.ts`) notices posts up to 2000 px before they reach the screen and
   sends them to the engine with a priority = distance from the viewport.
3. The engine runs three stages, cheapest first:
   - **Cache** — seen this post under these rule versions before? Reuse the answer.
   - **Keyword prefilter** (`shared/prefilter.ts`) — whole-word match against compiled keywords and
     entities. Hit → hide, reason "Matches: elbaf". No hit and only spoiler/topic rules → show.
   - **On-device model** — only if a *mood* rule is on (rage bait can't be keyword-matched). Posts go into
     a priority queue, are batched 5 at a time, and Gemini Nano returns JSON verdicts.
4. The verdict goes back to the tab. Hidden posts get a blurred cover:
   `🔒 Hidden on-device · <reason> · Show anyway`. Click it to reveal.

Details worth knowing:

- **Why an offscreen document?** Chrome's Prompt API isn't reliably available in content scripts, and a
  service worker can be killed at any time. The offscreen page is a hidden extension page that stays
  alive and owns Firebase, the model, the queue and the cache. The service worker only makes sure it exists.
- **Fail-closed vs fail-open.** While the model is deciding, spoiler rules cover the post ("Checking…")
  because one leaked spoiler is the whole failure. Mood-only rules leave the post visible until decided.
- **X recycles DOM nodes** as you scroll. Everything is keyed by post id, not by element, and the cover
  is re-applied when a node starts showing a different post.
- **Hidden tab = no work.** Background tabs drop their queued posts.
- **Errors never block the feed.** Bad model output or a crashed model → the post is shown.
- **No model on this machine?** The engine says "keyword-only mode". It never retries in the cloud.

## 4. Android

`NotificationBouncerService` is a notification listener. For notifications from X, Reddit and YouTube it
builds the same `Post` shape from title + text and runs the **same prefilter** (a Kotlin port, tested
against the same `shared/testvectors.json`). Keyword hit → `cancelNotification` at once. Mood rules ask
the on-device model. A local log records time, app, rule and reason — not the text.

Rules arrive through a Firestore listener, so a rule you add in Chrome reaches the phone by itself.

## 5. Which Firebase product does what

| Product | Job |
|---|---|
| **AI Logic** | All three models: on-device classifier, cloud compiler with Google Search, fixer |
| **Auth** | Email/password; the same account on laptop and phone |
| **Firestore** | `users/{uid}/rules` and `users/{uid}/settings/main` — rules and settings only |
| **Remote Config** | Cloud model name, prompts, batch size, prefetch margin, site selectors — live-tunable |
| **App Check** | Keeps other people from using your AI quota (debug tokens for the hackathon) |

No Cloud Functions, no server. Everything is client-side.

## 6. Privacy — and where the code enforces it

| Promise | Where |
|---|---|
| Posts are classified only on-device | `models.ts`: classifier is `ONLY_ON_DEVICE`, and the result is thrown away unless `inferenceSource` says on-device |
| No cloud fallback | `engine.ts`: no local model → verdict "show", status `keyword-only` |
| Cloud sees only rule text | `compile()` takes the rule text and nothing else |
| Fixer needs consent | `rules/main.ts`: `confirm("Send these N posts to the cloud…")` |
| Nothing about your feed is stored remotely | Firestore gets `Rule` objects and settings, nothing else |
| No content logging | Only error messages are recorded. Fixer's "recent posts" list lives in memory only and is gone when Chrome closes |

## 7. Questions a judge may ask

**"Why not just use the cloud model for everything?"**
Privacy (your whole feed would be uploaded), cost (thousands of posts a day per user), and latency (posts
must be decided before they scroll into view).

**"Why not on-device for everything?"**
Nano doesn't know what happened in this week's chapter. Compiling a rule is a knowledge problem.

**"How do you keep up with scrolling?"**
Most posts never reach the model: cache and keywords answer first. The rest are prefetched 2000 px ahead,
prioritised by distance, and batched five per prompt.

**"What if the small model returns garbage?"**
Output is schema-constrained JSON, validated per item. Anything invalid means the post is shown and not
cached.

**"What if X changes its HTML?"**
Selectors are JSON in Remote Config. Fix them in the console; running browsers pick up the change. They
are data, not code, so this is fine under Manifest V3.

**"What's actually sent to Google?"**
The sentence you typed as a rule. Plus posts you explicitly tick in the Rule Fixer. That's all.

**"How accurate is it?"**
Answer only with a number you measured on the eval page with real posts. See section 9.

## 8. Demo script (under 3 minutes)

1. (20 s) The problem: a spoiler in your feed. The pitch line.
2. (40 s) Add `hide One Piece spoilers`. Show the compiled summary, keywords, and the Google Search chip.
   Say: "only this sentence went to the cloud."
3. (40 s) Scroll X. Posts blur with `🔒 Hidden on-device · Matches: …`. Click one to show it anyway.
4. (30 s) Add `hide rage bait`. Point at "On-device AI active" and the per-batch milliseconds. Optional:
   turn Wi-Fi off and keep scrolling — it still filters.
5. (30 s) Phone: a Reddit spoiler notification arrives and disappears; show the Bounced log.
6. (20 s) Remote Config: break the X selector in the console, fix it, no reinstall.

## 9. What is proven and what is not — read before you present

**Proven by running it** (headless Chrome with the built extension, against a mocked X timeline):

- The extension builds, type-checks, and 20 unit tests pass, including the prefilter parity vectors.
- Install opens onboarding; the engine starts; the rule editor works.
- Keyword path end to end: posts blur with the right reason, posts beyond the prefetch margin are decided
  only when you scroll near them, recycled nodes are re-keyed, "Show anyway" works, turning a rule off
  uncovers posts live, stats count.
- Model path through Firebase's `ONLY_ON_DEVICE` code with a **stand-in** model: batches of 5, JSON
  constraint passed, invalid answers shown and not cached, cache hits after reload, Fixer list fills.

**Not proven yet — you have to do these:**

- **Real Gemini Nano.** Nobody has run the classifier on a real model yet. No accuracy number and no
  real ms-per-batch number exist. Don't quote either until you run the eval page on your machine.
- **Any cloud call.** No Firebase project was connected. Rule compiling, Google Search grounding, sign-in,
  Firestore sync, Remote Config and App Check are written against the installed SDK's types but have never
  talked to a real backend.
- **Real websites.** Selectors for X, Reddit and YouTube are the spec's defaults (YouTube's has extra
  fallbacks). They have not been checked against today's live pages.
- **The Android app has never been compiled.** There was no JDK or Android SDK on the build machine. The
  Firebase class and method names were checked against the published library files, but expect a few
  compile fixes on first open in Android Studio. Nothing about notifications is tested on a phone.
- **The eval set is synthetic.** 64 posts written for development, not collected from real feeds. The
  "≥85% accuracy" target is unmeasured.
- Not built: landing page, release zip, demo video.

**One limitation to state honestly in the video:** on Android, the on-device model only runs while the
app is in the foreground, so background notification filtering is keyword-based (spoiler and topic rules).

## 10. Your checklist, in order

1. Firebase console steps (README → Setup → 1). Put the web config and a debug token in `.env`.
2. `cd extension && npm install && npm run build`, load `extension/dist` unpacked.
3. Onboarding → **Enable on-device AI**. Wait for the download.
4. Add a rule. If compiling fails, the message says why (usually App Check token or model name).
5. Open X, Reddit, YouTube. If nothing blurs on a site, its selectors need updating (Remote Config
   `site_selectors`, or `extension/src/shared/config.ts`).
6. Rule editor → **Eval harness** → Run. Write down accuracy and ms per batch. Replace the synthetic posts
   with real ones first if you want to quote the number.
7. Open `android/` in Android Studio, add `google-services.json`, fix whatever the first build complains
   about, test on a real phone.
8. Record the video, add its link to the README, zip the production build, submit by Nov 30.

## 11. Glossary

- **Gemini Nano** — Google's small model that runs inside Chrome / on Android, no network needed.
- **Prompt API** — Chrome's built-in API for talking to Gemini Nano.
- **Firebase AI Logic** — Firebase SDK that calls Gemini in the cloud *or* on-device through one interface.
- **Hybrid inference** — choosing per request where the model runs (`ONLY_ON_DEVICE`, `PREFER_IN_CLOUD`, …).
- **Grounding with Google Search** — letting cloud Gemini run searches and base its answer on the results.
- **Offscreen document** — a hidden extension page; here, the engine.
- **Manifest V3 (MV3)** — current Chrome extension platform; forbids downloading and running remote code.
- **App Check** — proves requests come from your app, protecting your quota.
- **Remote Config** — key/value settings you change in the Firebase console and apps pick up live.
- **Prefilter** — the instant keyword stage that runs before the model.
- **Fail-closed / fail-open** — when unsure, hide (closed) or show (open).
