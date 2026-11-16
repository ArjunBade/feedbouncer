# FeedBouncer — Build Spec

Entry for Google #BuildHybridAI 2026 (Devpost). Deadline: Dec 1 2026 (confirm on Devpost). We submit Nov 30.

FeedBouncer = natural-language feed filter. User writes rules ("hide One Piece spoilers", "hide rage bait"). Cloud Gemini + Google Search compiles each rule once; on-device Gemini Nano classifies every post locally. Chrome extension (X, Reddit, YouTube) + Android companion that filters push notifications with the same rules.

Core idea to preserve everywhere: **cloud = knowledge (once per rule), device = volume (every post).**

---

## 0. How to work (read first)

- Work milestone by milestone (section 11). After **M0**, STOP and report gate results before writing feature code.
- **Never trust memory for API names.** Before using any Firebase / Chrome API, check the installed typings (`node_modules/firebase/**/*.d.ts`, Android SDK sources) or official docs. Docs:
  - https://firebase.google.com/docs/ai-logic/hybrid/web/get-started
  - https://firebase.google.com/docs/ai-logic/hybrid/web/configuration-options
  - https://firebase.google.com/docs/ai-logic/grounding-google-search
  - https://firebase.google.com/docs/ai-logic/hybrid/android/get-started
  - https://developer.chrome.com/docs/extensions/ai/prompt-api
  - https://firebase.google.com/docs/auth/web/chrome-extension
- Minimal, readable code. No frameworks unless listed. No speculative abstractions.
- You can't click in Chrome or the Firebase console. When a step needs a human, print exact numbered steps and wait.
- Commit at the end of each milestone with a clear message.
- If a gate fails, propose the fallback from section 11 instead of improvising.

## 1. Non-negotiable rules

1. **Feed posts and notification text are classified ON-DEVICE ONLY** (`InferenceMode.ONLY_ON_DEVICE`). Never add a cloud fallback for classification. If no on-device model → keyword-only mode.
2. Cloud only ever receives: rule text the user typed, and posts the user explicitly flags in the Rule Fixer flow (with a visible "send these N posts" confirmation).
3. Never log post/notification content anywhere (console in production builds, analytics, crash reports, Firestore).
4. Firestore stores rules + settings only. Never posts, verdicts, hidden-post logs, or browsing data.
5. App Check debug token never committed. Read from `.env` at build time; `.env` is gitignored.
6. Firebase AI Logic must be imported and actually called at runtime (hackathon requirement).
7. Repo must have Apache-2.0 `LICENSE` at root.

## 2. Verified platform facts (as of Nov 2026)

- Web hybrid inference modes: `PREFER_ON_DEVICE`, `ONLY_ON_DEVICE` (throws if no local model), `PREFER_IN_CLOUD`, `ONLY_IN_CLOUD`.
- Web on-device inference: Chrome desktop only; single-turn generation; structured output (JSON/enum) supported in hybrid config.
- Web SDK: `initializeDeviceModel()` must be called on/after a user interaction (button click) → do it in the onboarding page, not the offscreen doc.
- Responses expose whether they ran on-device or in cloud (inference source) → use for the 🔒/☁️ badge.
- Default cloud model in older SDKs was a Gemini 2.5 model; Firebase docs say 2.5 models shut down Oct 2026. **Always set the cloud model explicitly** via Remote Config key `cloud_model` (default `gemini-3.1-flash-lite`; verify it's listed in the console).
- Chrome extensions: `LanguageModel` (Prompt API) is exposed in extension window and worker contexts — NOT reliably in content scripts. Run AI in the offscreen document.
- Firebase Auth in MV3 extension: import from `firebase/auth/web-extension` (email/password works directly). Popup/redirect sign-in needs offscreen iframe — don't use it.
- App Check is auto-enforced when AI Logic is set up via console. Web debug: set `self.FIREBASE_APPCHECK_DEBUG_TOKEN = <token from .env>` before `initializeAppCheck`. Hackathon accepts debug tokens.
- Grounding with Google Search: pass `tools: [{ googleSearch: {} }]` on a cloud model. Response `groundingMetadata.searchEntryPoint.renderedContent` holds HTML/CSS for the **required** Google Search suggestions — must be rendered wherever the grounded result (compiled rule) is shown. Model may choose not to search; then no groundingMetadata.
- Android: `com.google.firebase:firebase-ai:17.17.0`, `com.google.firebase:firebase-ai-ondevice:16.0.0-beta05`, `com.google.firebase:firebase-appcheck-debug:19.4.1` (check for newer). On-device via ML Kit Prompt API (beta, specific devices only), single-turn text (+ single Bitmap image). Config via `OnDeviceConfig(mode = InferenceMode.X)`.
- Cloud Functions would require the Blaze plan → **no server code**. Rule refresh happens client-side.

## 3. Repo layout

```
feedbouncer/
  CLAUDE.md  README.md  LICENSE  .gitignore  .env.example
  shared/
    testvectors.json        # prefilter parity tests used by both platforms
  extension/
    manifest.json
    build.mjs               # esbuild: content=iife, everything else=esm
    package.json  tsconfig.json
    src/
      shared/  types.ts  messages.ts  config.ts  prefilter.ts  prompts.ts
      content/ index.ts  watcher.ts  overlay.ts  adapters/{x.ts,reddit.ts,youtube.ts}
      background/sw.ts
      offscreen/ offscreen.html  engine.ts  firebase.ts  models.ts  queue.ts  cache.ts
      onboarding/ index.html  main.ts
      rules/ index.html  main.ts          # rule editor (options page)
      eval/ index.html  main.ts           # eval harness page
  android/                                 # Kotlin + Jetpack Compose
  firebase/
    firebase.json  firestore.rules  remoteconfig.template.json
  eval/
    posts.jsonl                            # labelled eval set (text only)
```

Tooling: TypeScript + esbuild only (no React, no Vite plugin). Plain HTML/CSS for extension pages. Firebase JS SDK latest v12.x.

## 4. Shared types (`extension/src/shared/types.ts`; mirror in Kotlin)

```ts
type Site = 'x' | 'reddit' | 'youtube' | 'android-notif';
interface Post { id: string; site: Site; author: string; text: string; linkTitle?: string; alt?: string; }
type RuleType = 'spoiler' | 'topic' | 'mood';
interface CompiledRule {
  keywords: string[];        // lowercase, matched as whole words/phrases
  entities: string[];        // names, titles, chapter/episode markers
  hideExamples: string[];    // 5
  showExamples: string[];    // 5
  summary: string;           // one line, shown to user
}
interface Rule {
  id: string; text: string; type: RuleType; enabled: boolean;
  version: number;           // bump on any change → invalidates cache
  compiled?: CompiledRule; compiledAt?: number; searchEntryPointHtml?: string;
}
interface Verdict { postId: string; hide: boolean; ruleId?: string; reason?: string;
  source: 'cache' | 'keyword' | 'on-device'; ruleVersions: string; } // e.g. "r1:3,r2:1"
```

## 5. Chrome extension components

**manifest.json (MV3):** permissions `storage`, `offscreen`; host_permissions for `https://x.com/*`, `https://www.reddit.com/*`, `https://www.youtube.com/*`; content script on those hosts; options_page = rules editor; onboarding opened on install.

**Site adapters** (`content/adapters/*.ts`) — each exports `{ findPosts(root): Element[]; extract(el): Post | null; }`. Selectors come from Remote Config `site_selectors` (via engine), with bundled defaults below. **Verify each selector in M0 against live pages**:
- X: post `article[data-testid="tweet"]`, text `[data-testid="tweetText"]`, id from `a[href*="/status/"]` → numeric status id.
- Reddit: post `shreddit-post`, title from `post-title` attr, id from `id` attr / permalink.
- YouTube: post `ytd-rich-item-renderer`, title `#video-title`, id from `watch?v=` in href.
Selectors are data (JSON), never code — MV3 forbids remote code.

**Watcher** (`content/watcher.ts`) — MutationObserver for new posts; IntersectionObserver with `rootMargin` = Remote Config `prefetch_margin_px` (default 2000) to compute priority (distance to viewport). Pause sending on `document.visibilityState === 'hidden'`. X recycles DOM nodes: always key by `Post.id`, re-apply verdict when a node's post id changes.

**Prefilter** (`shared/prefilter.ts`) — pure function `(post, rules) → 'hide' | 'show' | 'model'`:
- any enabled rule keyword/entity hit → `hide` (record ruleId + reason "Matches: <term>")
- only spoiler/topic rules enabled and no hits → `show`
- any mood rule enabled → `model`
Must pass `shared/testvectors.json` (same file used by Android tests).

**Overlay** (`content/overlay.ts`) — blur via a class on the post element + small label (reason + 🔒 badge + "Show anyway"). Pending state: spoiler rules → covered with "Checking…" (fail-closed); mood-only → visible until verdict (fail-open).

**Service worker** (`background/sw.ts`) — only ensures the offscreen document exists (`chrome.runtime.getContexts` / `chrome.offscreen.createDocument`) and relays messages. No state.

**Offscreen engine** (`offscreen/*`) — owns Firebase init, models, queue, cache:
- `firebase.ts`: initializeApp, App Check (debug token from build-time env), Auth (`firebase/auth/web-extension`), Remote Config fetchAndActivate, Firestore.
- `models.ts`:
  - `classifier` = `getGenerativeModel(ai, { mode: ONLY_ON_DEVICE, ... })` with structured output = JSON array of `{id, hide, ruleId, reason}`.
  - `compiler` = plain cloud model, `model: cloud_model`, `tools: [{ googleSearch: {} }]`. **M0 check:** if grounding + responseSchema can't be combined, request JSON in text and validate.
  - `fixer` = `PREFER_IN_CLOUD`, cloud model `cloud_model`.
  - If `classifier` throws "no on-device model" → set engine status `keyword-only`, never retry in cloud.
- `queue.ts`: priority queue (lowest distance first), concurrency 1, batch size = `batch_size` (default 5). Truncate each post text to `max_post_chars` (default 400).
- `cache.ts`: `chrome.storage.local` (or IndexedDB) map `postId+ruleVersions → Verdict`, LRU cap 5000.
- Validate every model JSON; on parse failure → verdict `show` with no badge (never block feed on errors).

**Onboarding page** — explains privacy in 3 lines; button "Enable on-device AI" → calls `initializeDeviceModel()` (verify name in typings) and shows download/availability status; email/password sign-up/sign-in.

**Rules editor (options page)** — list/add/edit/delete rules, type auto-suggested by compiler but editable; on save → compile in cloud → show `summary`, keywords, and **render `searchEntryPointHtml`** (inside a shadow root). Rule Fixer: user picks wrongly-hidden/shown posts from local hidden log → confirmation "Send these N posts to the cloud?" → fixer returns improved CompiledRule → version++.

**Rule refresh** — on engine start and daily: if `now - compiledAt > rule_refresh_days` (default 3 for spoiler, 30 otherwise) → recompile.

**Local stats** — counts per rule per site per day in `chrome.storage.local`; shown on rules page. No content.

## 6. Prompts (`shared/prompts.ts`; also stored in Remote Config so they can be tuned live)

Classifier (on-device; keep short — small model, small context):
```
You filter social media posts for a user. For each post decide if ANY rule says to hide it.
Rules:
{{#rules}}- [{{id}}] ({{type}}) {{text}}. Signals: {{summary}}. Hide like: {{hideExamples|first2}}. Keep like: {{showExamples|first2}}.
{{/rules}}
Posts:
{{#posts}}<post id="{{id}}">{{text}}</post>
{{/posts}}
Return a JSON array, one item per post: {"id","hide":true|false,"ruleId":string|null,"reason":"<=8 words"}.
When unsure, hide=false.
```

Compiler (cloud + Google Search):
```
A user wants to filter their social feed with this rule: "{{ruleText}}".
Use Google Search for current facts (latest chapters/episodes, new names, recent events) when relevant.
Return ONLY JSON:
{"type":"spoiler|topic|mood","keywords":[...<=30, lowercase],"entities":[...<=30],
 "hideExamples":[5 short realistic posts to hide],"showExamples":[5 similar posts to keep],
 "summary":"one line"}
For mood rules (e.g. rage bait) keywords may be empty; describe the pattern in summary.
```

Fixer (cloud):
```
Rule: "{{ruleText}}". Current compiled rule: {{compiledJson}}.
These posts were classified wrongly: {{flaggedPosts with expected label}}.
Return an improved compiled rule in the same JSON shape.
```

## 7. Firebase

**Remote Config template** (`firebase/remoteconfig.template.json`) keys + defaults:
`cloud_model`="gemini-3.1-flash-lite", `batch_size`=5, `prefetch_margin_px`=2000, `max_post_chars`=400, `rule_refresh_days_spoiler`=3, `rule_refresh_days_other`=30, `classifier_prompt`, `compiler_prompt`, `fixer_prompt`, `site_selectors`=JSON of section 5 defaults.

**Firestore** — `users/{uid}/rules/{ruleId}` (Rule), `users/{uid}/settings/main` ({enabledSites, sensitivity}).
`firebase/firestore.rules`:
```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /users/{uid}/{doc=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
  }
}
```

**Auth** — email/password on both platforms (same account syncs rules).

## 8. Android companion (`android/`)

Kotlin + Jetpack Compose. Package `dev.feedbouncer.app` (change if needed). minSdk = whatever firebase-ai-ondevice requires.

- `NotificationBouncerService : NotificationListenerService` — for packages from settings (defaults: X `com.twitter.android`, Reddit `com.reddit.frontpage`, YouTube `com.google.android.youtube`; verify package names). Extract title+text → Post(site='android-notif', id=sbn.key). Prefilter (Kotlin port, must pass `shared/testvectors.json`) → keyword hit: `cancelNotification(sbn.key)` immediately. `model` → on-device classifier (`ONLY_ON_DEVICE`) → cancel if hide. Log locally (Room or DataStore): time, app, ruleId, reason — NOT text.
- `RuleRepository` — Firestore listener on `users/{uid}/rules`; same Rule shape.
- `Models` — classifier `ONLY_ON_DEVICE`; compiler cloud with `Tool.googleSearch()`; fixer `PREFER_IN_CLOUD`. Cloud model name from Remote Config `cloud_model`.
- App Check debug provider (`DebugAppCheckProviderFactory`).
- Screens: Onboarding (sign-in, grant notification access deep link, on-device model status), Rules (list/edit; render searchEntryPoint HTML in a WebView), Bounced log.
- Known limit (document in README): a notification may flash/sound before a model-based cancel; keyword hits are near-instant.

## 9. Eval harness

- `eval/posts.jsonl`: `{"id","text","labels":{"<ruleId>":true|false}}` — ~150 posts collected by humans from real feeds (text only), 4 rules: 1 spoiler, 1 topic, 2 mood.
- `extension/src/eval/` page: loads posts + rules, runs prefilter + on-device classifier in batches, prints precision/recall per rule, % decided by keyword vs model, mean ms per batch. Targets: ≥85% accuracy overall.

## 10. README must include

What it is (value prop), the hybrid split and why, how Firebase AI Logic is used (point to `offscreen/models.ts` and Android `Models.kt`), setup (Firebase console steps, `.env`, build, load unpacked, Android build), Gemini Nano hardware note, privacy guarantees, known limits, Apache-2.0 license, demo video link.

## 11. Milestones (A = Chrome owner, B = Android/Firebase owner)

**M0 — Spikes (Nov 17–18). Gates; report results before continuing.**
- A1: extension skeleton builds; onboarding button triggers on-device model download; `ONLY_ON_DEVICE` call from offscreen doc returns valid JSON array for 5 posts. **Record ms per batch.**
- A2: X adapter extracts 20 posts with stable ids on a live timeline.
- B1: Firebase project wired (human steps), App Check debug works on web + Android, compiler call with Google Search returns parseable JSON + searchEntryPoint.
- B2: test phone: on-device model available? `cancelNotification` works for X/Reddit/YouTube?
- Fallbacks: no Nano on laptop → test on teammate's / reduce scope to keyword+on-device where available. Slow Nano → batch_size 3, rely more on prefilter. No supported phone → Android runs keyword-only + cloud rule editor (state this honestly in README/video).

**M1 — Walking skeleton (Nov 19–20, A).** Hardcoded rule blurs matching X posts with reason + 🔒 badge from inference source.

**M2 — Rule compiler + sync + eval set (Nov 21–23).** Rules editor with search suggestions; Firestore + Auth; eval harness + eval set. Done: ≥85% on eval; new rule live in <15 s.

**M3 — Throughput engine (Nov 23–25, A).** Prefilter, priority queue, batching, cache, fail-closed/open, tab pause, Reddit adapter. Done: ≥90% of posts decided before entering viewport during normal scroll; no visible jank.

**M4 — Android notification bouncer (Nov 19–26, B, parallel).** Done: a spoiler notification from Reddit is cancelled and logged.

**M5 — Remote Config live ops + Fixer + polish (Nov 26–28).** Selectors/prompts/tuning from Remote Config; Rule Fixer; stats; YouTube adapter if time; landing page on Firebase Hosting. Done: deliberately broken X selector fixed from console without reinstall.

**M6 — Ship (Nov 29–30).** README, LICENSE, release zip with debug token baked in (not in repo), demo video (≤3 min, English), Devpost text, clean-profile test from fresh clone.

## 12. Human-only steps (print these when needed)

1. Firebase console: create project → AI Services > AI Logic → Get started → Gemini Developer API.
2. Register Web app (extension) and Android app (package name + SHA-1 if needed); download configs.
3. App Check: register debug tokens for web + Android.
4. Authentication: enable Email/Password.
5. Firestore: create database; deploy `firebase/firestore.rules`.
6. Remote Config: deploy `firebase/remoteconfig.template.json` (`firebase deploy --only remoteconfig,firestore:rules`).
7. Chrome: `chrome://extensions` → Developer mode → Load unpacked `extension/dist`.
8. Android: grant Notification access in Settings when prompted.
