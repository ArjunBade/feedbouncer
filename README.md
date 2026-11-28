# FeedBouncer

**Tell your feed what you don't want to see, in plain words.** "Hide Marvel Doomsday spoilers." "Hide rage bait."
FeedBouncer is a Chrome extension that covers matching posts on X, Reddit and YouTube before you scroll to them.
The cloud learns each rule once; Gemini Nano on your device checks every post, so your feed never leaves the browser.

Built for Google #BuildHybridAI 2026 with **Firebase AI Logic** (platform: Web / Chrome).

- **Demo video:** _add the YouTube link here_
- **License:** [Apache-2.0](LICENSE)

## Why it's useful

- **Mute words don't work for spoilers.** Spoilers rarely use the words you'd mute, and they change every week.
  FeedBouncer asks a cloud model, with live web facts, to turn your sentence into this week's names and terms.
- **Some things have no keywords.** Rage bait is a tone, not a word. Gemini Nano judges those posts on your device.
- **Your reading stays private.** Only the rule you typed goes to the cloud. Posts from your feed are never
  sent, logged or stored.

## The hybrid split

> **Cloud = knowledge (once per rule). Device = volume (every post).**

| | Runs where | Sees | How often |
|---|---|---|---|
| **Rule compiler** | Cloud Gemini, with Google Search grounding (URL context as fallback) | Only the rule text you typed | Once per rule (plus a periodic refresh) |
| **Keyword prefilter** | Your device | Every post | Every post, instantly. Specific terms hide alone; generic ones ("leak", "ending") only next to a topic word |
| **Classifier** | Your device: Gemini Nano, `ONLY_ON_DEVICE` | Posts the keywords can't decide | In batches of 5 |
| **Rule Fixer** | `PREFER_IN_CLOUD`: cloud, falling back to Gemini Nano offline | Only posts you tick and confirm | When you ask |

Why: a rule like "hide One Piece spoilers" needs *current* knowledge (this week's chapter, new character
names). That is a cloud job, and it only needs the rule text. Reading every post in your feed is a privacy
and volume problem, so that happens locally. Post classification deliberately has **no** cloud fallback:
without a local model, FeedBouncer runs on keywords only.

## How Firebase AI Logic is used

All AI calls are in [`extension/src/offscreen/models.ts`](extension/src/offscreen/models.ts) (`firebase` 12.19, `firebase/ai`):

| Call | Firebase AI Logic setup |
|---|---|
| Classifier | `getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE })` with a JSON schema as the on-device `responseConstraint`. Each response's `inferenceSource` is checked, and only on-device answers are used. |
| On-device model download | `initializeDeviceModel()`, called from the onboarding page's **Enable on-device AI** button ([`onboarding/main.ts`](extension/src/onboarding/main.ts)). |
| Rule compiler | Cloud model named by Remote Config `cloud_model`, with `tools: [{ googleSearch: {} }]`. The search suggestions (`searchEntryPoint`) are shown on the rule card. |
| Compiler fallback | Same model with `tools: [{ urlContext: {} }]`: reads the topic's wiki and Wikipedia pages when Search is over quota. |
| Rule Fixer | `InferenceMode.PREFER_IN_CLOUD`. |

Where a rule's current facts come from, in order:
1. **Google Search grounding**: the model searches, and the Google Search suggestions are shown on the rule card.
2. **URL context**, when Search is over quota: the model drafts the rule from memory and suggests source
   pages (the topic's wiki, Wikipedia). It then reads those pages plus the Wikipedia page for the rule's main
   name, and updates the draft. The card says which sites were read. After a quota error, Search is skipped
   for an hour.
3. **The model's own knowledge**, if no page could be read. The card says so in one line; hover for the reason.

Other Firebase products:

| Product | Used for |
|---|---|
| **App Check** | Protects every AI Logic call (debug token, as the hackathon allows) |
| **Authentication** | Email/password sign-in, via `firebase/auth/web-extension` |
| **Firestore** | Your rules and settings, so they sync between browsers. Nothing else |
| **Remote Config** | Prompts, the cloud model name, batch size and refresh intervals, and per-site CSS selectors. All of these can be changed without an update |

## Setup

### 1. Firebase console (once)

1. Create a project → **AI Services → AI Logic → Get started → Gemini Developer API**.
2. Register a **Web app** (for the extension).
3. **App Check**: register a debug token for the web app (any UUID, e.g. from `uuidgen`).
4. **Authentication**: enable Email/Password.
5. **Firestore**: create the database.
6. Deploy rules and the Remote Config template:
   `cd firebase && firebase deploy --only remoteconfig,firestore:rules --project <your-project-id>`
   Re-deploy whenever `remoteconfig.template.json` changes: the console values override the bundled ones.
   (Selector data whose `v` is older than the build's is ignored, so a stale template can't break sites.)
7. In Remote Config, check that `cloud_model` (default `gemini-3.5-flash-lite`) is a model your project
   can use with Grounding with Google Search; change it there if not. On the free tier, Search grounding
   has its own small quota; when it runs out, rules get current facts by reading source pages instead
   (URL context, see above).

### 2. Chrome extension

Needs Node.js 23.6 or newer (the tests run TypeScript files directly with `node --test`).

```sh
cp .env.example .env        # fill in the web app config + App Check debug token
cd extension
npm install
npm test                    # prefilter vectors, prompt/parse, Remote Config template parity
npm run build               # → extension/dist
```

`chrome://extensions` → Developer mode → **Load unpacked** → `extension/dist`. The onboarding page opens:
click **Enable on-device AI**, optionally sign in, then add a rule.

### 3. Try it

1. Add a rule such as *hide GTA 6 content*. After a few seconds the card shows the compiled words and where
   the live facts came from.
2. Open YouTube and search "gta 6", or open Reddit or X. Matching posts are covered with the reason;
   click a cover to show the post anyway.
3. Add a mood rule such as *hide rage bait* to have Gemini Nano check the posts keywords can't decide.
4. Rule editor → **Accuracy test** runs the prefilter and Gemini Nano on the labelled set in `eval/`.

Without a `.env` the extension still builds and runs in keyword-only local mode (no cloud compile, no
sync) — you can type keywords by hand in the rule editor.

A build contains the App Check debug token from `.env`. Don't share `dist/` or a zip of it publicly:
anyone with the token can spend the project's Gemini quota. Revoke the token in the console if one leaks.

## Gemini Nano hardware note

- **Chrome**: desktop only (Windows, macOS, Linux, ChromeOS on supported hardware), Chrome 138+, several GB
  of free disk, and a capable GPU or enough RAM. See <https://developer.chrome.com/docs/ai/prompt-api>.
- No local model? FeedBouncer says so and runs **keyword-only**. It never falls back to the cloud for posts.

## Privacy guarantees

1. Feed posts are classified **on-device only**. There is no cloud fallback for
   classification anywhere in the code; without a local model the app is keyword-only.
2. The cloud receives only (a) rule text you typed, and (b) posts you tick in the Rule Fixer after a
   "Send these N posts to the cloud?" confirmation.
3. Post text is never logged, never sent to analytics, and never written to disk. The local verdict
   cache (IndexedDB) stores post IDs with the hide/show answer and a short reason, not the post.
4. Firestore stores rules and settings only. Stats are local counters (rule × site × day).

## Known limits

- Spoiler and topic rules are decided by the compiled keywords and names only; Gemini Nano is used for
  mood rules (and any post a mood rule could apply to). A spoiler with none of the keywords gets through.
- Not covered yet: Reddit comments and search results, old.reddit.com, X's trends sidebar, and the main
  video on a YouTube watch page.
- Keyword rules are blunt: "hide crypto" hides every post containing a compiled keyword.
- Site selectors break when sites change their markup. They are data in Remote Config
  (`site_selectors`), so they can be changed from the console without a reinstall (not yet tried live).
- "Show anyway" is a click anywhere on the covered post.
- Web on-device inference is single-turn and best in English.
- `eval/posts.jsonl` is currently a **synthetic seed set**, not posts collected from real feeds (see
  `eval/README.md`). Accuracy numbers must be measured on real data before being quoted.
- App Check uses debug tokens (accepted by the hackathon); not suitable for a public release.

## Repo layout

```
shared/testvectors.json   prefilter test vectors
extension/                Chrome MV3 extension (TypeScript + esbuild, no framework)
firebase/                 firestore.rules, Remote Config template
eval/                     labelled eval set + pre-compiled rules for the Accuracy test page
```

## License

[Apache-2.0](LICENSE)
