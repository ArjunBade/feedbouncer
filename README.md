# FeedBouncer

**Tell your feed what you don't want to see, in plain words.** "Hide One Piece spoilers." "Hide rage bait."
FeedBouncer is a Chrome extension (X, Reddit, YouTube) plus an Android companion that filters push
notifications with the same rules.

Entry for Google #BuildHybridAI 2026. Demo video: _TBD — add link before submitting._

## The hybrid split

> **Cloud = knowledge (once per rule). Device = volume (every post).**

| | Runs where | Sees | How often |
|---|---|---|---|
| **Rule compiler** | Cloud Gemini + Google Search grounding | Only the rule text you typed | Once per rule (plus a periodic refresh) |
| **Keyword prefilter** | Your device | Every post | Every post, instantly |
| **Classifier** | Your device (Gemini Nano, `ONLY_ON_DEVICE`) | Posts the keywords can't decide | In batches of 5 |
| **Rule Fixer** | Cloud preferred | Only posts you tick and confirm | When you ask |

Why: a rule like "hide One Piece spoilers" needs *current* knowledge (this week's chapter, new character
names). That is a cloud + search job, and it only needs the rule text. Reading every post in your feed is a
privacy and volume problem, so that happens locally and never leaves the browser.

## How Firebase AI Logic is used

- Web: [`extension/src/offscreen/models.ts`](extension/src/offscreen/models.ts) — `getGenerativeModel` in
  `InferenceMode.ONLY_ON_DEVICE` (classifier, structured JSON output), a cloud model with
  `tools: [{ googleSearch: {} }]` (compiler), and `PREFER_IN_CLOUD` (fixer).
- Android: [`android/app/src/main/java/dev/feedbouncer/app/Models.kt`](android/app/src/main/java/dev/feedbouncer/app/Models.kt)
  — the same three models with `OnDeviceConfig(mode = InferenceMode.…)` and `Tool.googleSearch()`.

Also used: Firebase Auth (email/password), Firestore (rules + settings only), Remote Config (cloud model
name, prompts, tuning, site selectors — changeable live), App Check (debug tokens).

## Setup

### 1. Firebase console (once)

1. Create a project → **AI Services → AI Logic → Get started → Gemini Developer API**.
2. Register a **Web app** (for the extension) and an **Android app** (package `dev.feedbouncer.app`).
   Download `google-services.json` into `android/app/`.
3. **App Check**: register a debug token for the web app (any UUID, e.g. from `uuidgen`) and, after the
   first Android run, the token printed in logcat.
4. **Authentication**: enable Email/Password.
5. **Firestore**: create the database.
6. Deploy rules and the Remote Config template:
   `cd firebase && firebase deploy --only remoteconfig,firestore:rules --project <your-project-id>`
7. In Remote Config, check that `cloud_model` (default `gemini-3.1-flash-lite`) is a model your project
   can use with Grounding with Google Search; change it there if not.

### 2. Chrome extension

```sh
cp .env.example .env        # fill in the web app config + App Check debug token
cd extension
npm install
npm test                    # prefilter parity vectors + prompt/parse unit tests
npm run build               # → extension/dist
```

`chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. The onboarding page opens:
click **Enable on-device AI**, optionally sign in, then add a rule.

Without a `.env` the extension still builds and runs in keyword-only local mode (no cloud compile, no
sync) — you can type keywords by hand in the rule editor.

Release zip (debug token baked in, never committed):
`npm run build:prod && (cd dist && zip -r ../../feedbouncer-extension.zip .)`

### 3. Android

Open `android/` in Android Studio (it downloads Gradle from `gradle/wrapper/gradle-wrapper.properties`),
add `app/google-services.json`, run on a device. In the app: sign in with the same account, grant
Notification access, download the on-device model if offered. `./gradlew test` runs the prefilter parity
test once Android Studio has generated the wrapper (or run it from the IDE).

## Gemini Nano hardware note

- **Chrome**: desktop only (Windows, macOS, Linux, ChromeOS on supported hardware), Chrome 138+, several GB
  of free disk, and a capable GPU or enough RAM. See <https://developer.chrome.com/docs/ai/prompt-api>.
- **Android**: only devices supported by the ML Kit Prompt API / AICore.
- No local model? FeedBouncer says so and runs **keyword-only**. It never falls back to the cloud for posts.

## Privacy guarantees

1. Feed posts and notification text are classified **on-device only**. There is no cloud fallback for
   classification anywhere in the code; without a local model the app is keyword-only.
2. The cloud receives only (a) rule text you typed, and (b) posts you tick in the Rule Fixer after a
   "Send these N posts to the cloud?" confirmation.
3. Post and notification content is never logged, never written to disk, never sent to analytics.
4. Firestore stores rules and settings only. Stats are local counters (rule × site × day). The Android
   bounced log stores time, app, rule and reason — not the text.

## Known limits

- **Android model stage needs the app in the foreground.** On-device inference through AICore is
  foreground-only, so in the background the notification listener is effectively keyword-only (spoiler and
  topic rules). Mood rules apply to notifications only while the app is open.
- A notification may flash or sound before a model-based cancel; keyword hits are near-instant.
- Keyword rules are blunt: "hide crypto" hides every post containing a compiled keyword.
- Site selectors break when sites change their markup. They are data in Remote Config
  (`site_selectors`), so they can be fixed from the console without a reinstall.
- "Show anyway" is a click anywhere on the covered post.
- Web on-device inference is single-turn and best in English.
- `eval/posts.jsonl` is currently a **synthetic seed set**, not posts collected from real feeds (see
  `eval/README.md`). Accuracy numbers must be measured on real data before being quoted.
- App Check uses debug tokens (accepted by the hackathon); not suitable for a public release.

## Repo layout

```
shared/testvectors.json   prefilter parity tests (run by both platforms)
extension/                Chrome MV3 extension (TypeScript + esbuild, no framework)
android/                  Kotlin + Jetpack Compose companion
firebase/                 firestore.rules, Remote Config template
eval/                     labelled eval set + pre-compiled rules for the eval page
WALKTHROUGH.md            plain-language tour of how everything works
```

## License

[Apache-2.0](LICENSE)
