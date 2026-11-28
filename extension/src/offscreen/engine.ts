// Offscreen engine: owns Firebase, models, queue, cache. Content scripts talk to it over a
// port (posts in, verdicts out); extension pages use request/response messages.
// PRIVACY: post text is never logged, never stored on disk, never sent to the cloud from here.
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth/web-extension';
import { collection, deleteDoc, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { DEFAULT_SELECTORS, DEFAULT_SETTINGS, DEFAULTS, RECENT_LOG_CAP, SELECTORS_VERSION, type Config } from '../shared/config';
import {
  FEED_PORT,
  type ContentMsg,
  type EngineMsg,
  type EngineState,
  type EvalResult,
  type FeedConfig,
  type LogEntry,
  type Request,
} from '../shared/messages';
import { prefilter } from '../shared/prefilter';
import {
  ruleVersions,
  type AllSelectors,
  type CompiledRule,
  type EngineStatus,
  type Post,
  type Rule,
  type Settings,
  type Verdict,
  type WebSite,
} from '../shared/types';
import { cacheGet, cacheKey, cacheSet, kvGet, kvSet, loadCache } from './cache';
import { fb, fetchConfig, readConfig, watchConfig } from './firebase';
import { classify, compile, deviceModelAvailable, fix } from './models';
import { BatchQueue, type Job } from './queue';

const DAY = 24 * 60 * 60 * 1000;

let cfg: Config = DEFAULTS;
let selectors: AllSelectors = DEFAULT_SELECTORS;
let rules: Rule[] = [];
let settings: Settings = DEFAULT_SETTINGS;
let status: EngineStatus = 'keyword-only';
let user: User | null = null;
let lastBatchMs: number | null = null;
let lastError: string | undefined;

const ports = new Map<chrome.runtime.Port, { id: number; site: WebSite }>();
let nextPortId = 1;
const recent: LogEntry[] = []; // in-memory only; feeds the Rule Fixer picker

const queue = new BatchQueue(runBatch, () => cfg.batch_size);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- config / rules state --------------------------------------------------

function applyConfig(): void {
  cfg = readConfig();
  selectors = DEFAULT_SELECTORS;
  try {
    const remote = JSON.parse(cfg.site_selectors) as Partial<AllSelectors> & { v?: number };
    // Older than this build's selectors (e.g. a stale template in the console) → keep the bundled ones.
    if ((remote.v ?? 0) >= SELECTORS_VERSION) {
      selectors = {
        x: { ...DEFAULT_SELECTORS.x, ...remote.x },
        reddit: { ...DEFAULT_SELECTORS.reddit, ...remote.reddit },
        youtube: { ...DEFAULT_SELECTORS.youtube, ...remote.youtube },
      };
    }
  } catch {
    // bad JSON in Remote Config → keep bundled defaults
  }
  broadcastConfig();
}

function feedConfig(site: WebSite): FeedConfig {
  const active = rules.filter((r) => r.enabled);
  const usesModel = status === 'on-device' && active.some((r) => r.type === 'mood');
  return {
    type: 'config',
    enabled: settings.enabledSites.includes(site) && active.length > 0,
    selectors: selectors[site],
    prefetchMarginPx: cfg.prefetch_margin_px,
    failClosed: usesModel && active.some((r) => r.type === 'spoiler'),
    ruleVersions: ruleVersions(rules),
    blockedSubreddits: site === 'reddit' ? [...new Set(active.flatMap((r) => r.compiled?.subreddits ?? []))] : undefined,
  };
}

function send(port: chrome.runtime.Port, msg: EngineMsg): void {
  try {
    port.postMessage(msg);
  } catch {
    // tab went away
  }
}

/** Rules/settings/config/status changed: drop queued work; tabs re-send what they still show. */
function broadcastConfig(): void {
  queue.clear();
  for (const [port, { site }] of ports) send(port, feedConfig(site));
}

let rulesWaiters: (() => void)[] = [];
const markRulesLoaded = () => rulesWaiters.splice(0).forEach((resolve) => resolve());
/** Resolves on the next rules load (or after 4 s, so a slow network never hangs the UI). */
const nextRules = () =>
  new Promise<void>((resolve) => {
    rulesWaiters.push(resolve);
    setTimeout(resolve, 4000);
  });

function setRules(next: Rule[]): void {
  rules = [...next].sort((a, b) => a.id.localeCompare(b.id));
  markRulesLoaded();
  broadcastConfig();
}

async function probeModel(): Promise<void> {
  const next: EngineStatus = (await deviceModelAvailable()) ? 'on-device' : 'keyword-only';
  if (next !== status) {
    status = next;
    broadcastConfig();
  }
}

// ---- persistence: Firestore when signed in, IndexedDB otherwise ------------

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T; // Firestore rejects undefined

/**
 * Firestore resolves a write only once the server confirms it. Offline the write is queued and
 * applied locally right away (the snapshot listener sees it), so don't keep the UI waiting.
 */
function synced(write: Promise<void>): Promise<void> {
  write.catch((e) => (lastError = `Firestore: ${errText(e)}`));
  return Promise.race([write, new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
}
const rulesCol = (uid: string) => collection(fb!.db, 'users', uid, 'rules');
const settingsDoc = (uid: string) => doc(fb!.db, 'users', uid, 'settings', 'main');

async function putRule(rule: Rule): Promise<void> {
  if (user) return synced(setDoc(doc(rulesCol(user.uid), rule.id), plain(rule)));
  setRules([...rules.filter((r) => r.id !== rule.id), rule]);
  await kvSet('localRules', rules);
}

async function removeRule(id: string): Promise<void> {
  if (user) return synced(deleteDoc(doc(rulesCol(user.uid), id)));
  setRules(rules.filter((r) => r.id !== id));
  await kvSet('localRules', rules);
}

async function putSettings(next: Settings): Promise<void> {
  if (user) return synced(setDoc(settingsDoc(user.uid), plain(next)));
  settings = next;
  broadcastConfig();
  await kvSet('localSettings', next);
}

let unsubscribe = () => {};

async function onUser(next: User | null): Promise<void> {
  unsubscribe();
  user = next;
  const localRules = (await kvGet<Rule[]>('localRules')) ?? [];
  if (!next) {
    settings = (await kvGet<Settings>('localSettings')) ?? DEFAULT_SETTINGS;
    setRules(localRules);
    return;
  }
  let first = true;
  const offRules = onSnapshot(
    rulesCol(next.uid),
    (snap) => {
      // First sign-in on this browser: move rules made while signed out into the account.
      if (first && snap.empty && localRules.length) {
        for (const r of localRules) void setDoc(doc(rulesCol(next.uid), r.id), plain(r));
        void kvSet('localRules', []);
      }
      first = false;
      setRules(snap.docs.map((d) => d.data() as Rule));
    },
    (e) => {
      lastError = `Firestore: ${e.message}`;
      markRulesLoaded();
    },
  );
  const offSettings = onSnapshot(
    settingsDoc(next.uid),
    (snap) => {
      settings = { ...DEFAULT_SETTINGS, ...(snap.data() as Partial<Settings> | undefined) };
      broadcastConfig();
    },
    () => {},
  );
  unsubscribe = () => {
    offRules();
    offSettings();
  };
}

// ---- classification pipeline: cache → prefilter → on-device model ----------

/** Short stable hash (djb2) so a prompt edit in Remote Config gives a new cache key. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36);
}

/** Cache key part: everything that changes what the model would answer for a post. */
const verdictTag = (rv: string) => `${rv}|${settings.sensitivity}|${hash(cfg.classifier_prompt)}`;

function remember(post: Post, verdict: Verdict): void {
  recent.push({ post: { ...post, text: post.text.slice(0, cfg.max_post_chars) }, verdict });
  if (recent.length > RECENT_LOG_CAP) recent.shift();
}

function handlePosts(port: chrome.runtime.Port, owner: number, items: { post: Post; priority: number }[]): void {
  const rv = ruleVersions(rules);
  const tag = verdictTag(rv);
  const verdicts: Verdict[] = [];
  for (const { post, priority } of items) {
    const cached = cacheGet(cacheKey(post.id, tag));
    if (cached) {
      verdicts.push({ ...cached, source: 'cache' });
      continue;
    }
    const pre = prefilter(post, rules);
    if (pre.decision === 'model' && status === 'on-device') {
      queue.push({ key: `${owner}|${post.id}`, owner, post, priority });
      continue;
    }
    // keyword hit, keyword miss, or keyword-only mode (no local model → show; never ask the cloud)
    const verdict: Verdict =
      pre.decision === 'hide'
        ? { postId: post.id, hide: true, ruleId: pre.ruleId, reason: pre.reason, source: 'keyword', ruleVersions: rv }
        : { postId: post.id, hide: false, source: 'keyword', ruleVersions: rv };
    remember(post, verdict);
    verdicts.push(verdict);
  }
  if (verdicts.length) send(port, { type: 'verdicts', verdicts });
}

async function runBatch(jobs: Job[]): Promise<void> {
  const rv = ruleVersions(rules);
  const tag = verdictTag(rv);
  const active = rules.filter((r) => r.enabled);
  // A scroll can re-queue a post whose batch was already in flight: answer those from cache.
  const done = jobs.filter((j) => cacheGet(cacheKey(j.post.id, tag)));
  for (const [port, { id }] of ports) {
    const verdicts = done.filter((j) => j.owner === id).map((j): Verdict => ({ ...cacheGet(cacheKey(j.post.id, tag))!, source: 'cache' }));
    if (verdicts.length) send(port, { type: 'verdicts', verdicts });
  }
  jobs = jobs.filter((j) => !done.includes(j));
  if (!jobs.length) return;
  const posts = jobs.map((j) => j.post);
  let raw: Awaited<ReturnType<typeof classify>> = posts.map(() => null);
  try {
    const t0 = performance.now();
    raw = await classify(posts, active, cfg, settings.sensitivity === 'strict');
    lastBatchMs = Math.round(performance.now() - t0);
  } catch (e) {
    lastError = `On-device model: ${errText(e)}`; // error text only, never post content
    await probeModel(); // model gone → keyword-only. No cloud retry, ever.
  }
  if (rv !== ruleVersions(rules)) return; // rules changed mid-flight; tabs already re-sent

  const byOwner = new Map<number, Verdict[]>();
  jobs.forEach((job, i) => {
    const r = raw[i];
    // Missing/invalid model answer → show the post (never block the feed on errors); not cached.
    const verdict: Verdict = { postId: job.post.id, hide: r?.hide ?? false, ruleId: r?.ruleId, reason: r?.reason, source: 'on-device', ruleVersions: rv };
    if (r) {
      cacheSet(cacheKey(job.post.id, tag), verdict);
      remember(job.post, verdict);
    }
    byOwner.set(job.owner, [...(byOwner.get(job.owner) ?? []), verdict]);
  });
  for (const [port, { id }] of ports) {
    const verdicts = byOwner.get(id);
    if (verdicts) send(port, { type: 'verdicts', verdicts });
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== FEED_PORT) return;
  const id = nextPortId++;
  port.onMessage.addListener(async (msg: ContentMsg) => {
    await ready;
    if (msg.type === 'hello') {
      ports.set(port, { id, site: msg.site });
      send(port, feedConfig(msg.site));
      void probeModel();
    } else if (msg.type === 'posts') {
      const info = ports.get(port);
      if (info && feedConfig(info.site).enabled) handlePosts(port, id, msg.items);
    } else if (msg.type === 'pause') {
      queue.dropOwner(id); // tab hidden: stop spending model time on it
    }
  });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    queue.dropOwner(id);
  });
});

// ---- rule operations (cloud is used here only: rule text, or user-confirmed flagged posts) ----

function findRule(id: string): Rule {
  const rule = rules.find((r) => r.id === id);
  if (!rule) throw new Error('Rule not found');
  return rule;
}

async function saveRule(text: string, id?: string): Promise<void> {
  const prev = id ? findRule(id) : undefined;
  // Editing keeps everything (including the last good compile) until a new compile succeeds.
  const rule: Rule = prev
    ? { ...prev, text, version: prev.version + 1 }
    : { id: `r${Date.now().toString(36)}`, text, type: 'topic', enabled: true, version: 1 };
  try {
    const out = await compile(text, cfg);
    Object.assign(rule, { type: out.type, compiled: out.compiled, compiledAt: Date.now(), searchEntryPointHtml: out.searchEntryPointHtml, grounded: out.grounded, sourcePages: out.sourcePages, groundingNote: out.groundingNote, edited: false });
  } catch (e) {
    // Keep the rule so the user doesn't lose it; they can add keywords by hand or retry.
    await putRule(rule);
    const kept = prev?.compiled ? ' The previous keywords are still active.' : '';
    throw new Error(`Saved, but cloud compile failed: ${errText(e)}.${kept}`);
  }
  await putRule(rule);
}

/**
 * Refresh of a rule the user (or the Rule Fixer) edited: keep their keywords, examples and summary,
 * and only add what is new (names, subreddits) from the fresh compile.
 */
function mergeCompiled(kept: CompiledRule, fresh: CompiledRule): CompiledRule {
  const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
  return { ...kept, entities: union(kept.entities, fresh.entities), subreddits: union(kept.subreddits, fresh.subreddits) };
}

let refreshing = false;
async function refreshStaleRules(): Promise<void> {
  if (refreshing || !fb) return;
  refreshing = true;
  try {
    for (const rule of rules) {
      const days = rule.type === 'spoiler' ? cfg.rule_refresh_days_spoiler : cfg.rule_refresh_days_other;
      // Never-compiled rules (cloud was down when saved) are retried; the rest refresh when stale.
      if (!rule.enabled || (rule.compiledAt && Date.now() - rule.compiledAt < days * DAY)) continue;
      const out = await compile(rule.text, cfg);
      const compiled = rule.edited && rule.compiled ? mergeCompiled(rule.compiled, out.compiled) : out.compiled;
      await putRule({ ...rule, compiled, compiledAt: Date.now(), searchEntryPointHtml: out.searchEntryPointHtml, grounded: out.grounded, sourcePages: out.sourcePages, groundingNote: out.groundingNote, version: rule.version + 1 });
    }
  } catch (e) {
    lastError = `Rule refresh: ${errText(e)}`;
  } finally {
    refreshing = false;
  }
}

function state(): EngineState {
  return { configured: !!fb, user: user?.email ?? null, status, rules, settings, cloudModel: cfg.cloud_model, lastBatchMs, error: lastError };
}

async function handle(req: Request): Promise<unknown> {
  await ready;
  switch (req.op) {
    case 'state':
      return state();
    case 'recentLog':
      return recent;
    case 'signIn':
    case 'signUp': {
      if (!fb) throw new Error('Firebase is not configured in this build');
      const fn = req.op === 'signIn' ? signInWithEmailAndPassword : createUserWithEmailAndPassword;
      const loaded = nextRules(); // the auth listener below switches the rule source
      await fn(fb.auth, req.email, req.password);
      await loaded;
      break;
    }
    case 'signOut': {
      if (!fb) break;
      const loaded = nextRules();
      await signOut(fb.auth);
      await loaded;
      break;
    }
    case 'saveRule':
      await saveRule(req.text.trim(), req.id);
      break;
    case 'patchRule': {
      const rule = findRule(req.id);
      const next: Rule = { ...rule, version: rule.version + 1 };
      if (req.patch.keywords || req.patch.contextWords) next.edited = true;
      if (req.patch.enabled !== undefined) next.enabled = req.patch.enabled;
      if (req.patch.type) next.type = req.patch.type;
      const clean = (list: string[], cap: number) => [...new Set(list.map((k) => k.trim().toLowerCase()).filter(Boolean))].slice(0, cap);
      if (req.patch.keywords || req.patch.contextWords) {
        const base = rule.compiled ?? { keywords: [], entities: [], hideExamples: [], showExamples: [], summary: '' };
        next.compiled = { ...base };
        if (req.patch.keywords) next.compiled.keywords = clean(req.patch.keywords, 30);
        if (req.patch.contextWords) next.compiled.contextWords = clean(req.patch.contextWords, 40);
      }
      await putRule(next);
      break;
    }
    case 'deleteRule':
      await removeRule(req.id);
      break;
    case 'setSettings':
      await putSettings(req.settings);
      break;
    case 'fixRule': {
      const rule = findRule(req.id);
      const compiled = await fix(rule, req.flagged, cfg);
      await putRule({ ...rule, compiled, compiledAt: Date.now(), version: rule.version + 1, edited: true });
      break;
    }
    case 'evalBatch': {
      await probeModel();
      if (status !== 'on-device') throw new Error('No on-device model (keyword-only mode)');
      const rv = ruleVersions(req.rules);
      const t0 = performance.now();
      const raw = await classify(req.posts, req.rules.filter((r) => r.enabled), cfg, false);
      const ms = Math.round(performance.now() - t0);
      const verdicts = req.posts.map((p, i): Verdict => ({ postId: p.id, hide: raw[i]?.hide ?? false, ruleId: raw[i]?.ruleId, reason: raw[i]?.reason, source: 'on-device', ruleVersions: rv }));
      return { verdicts, ms } satisfies EvalResult;
    }
    case 'recheckModel':
      await probeModel();
      break;
    case 'refreshConfig':
      await fetchConfig();
      applyConfig();
      break;
  }
  lastError = undefined;
  return state();
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.op === 'ping') {
    respond({ data: true }); // service worker checking that this script is up
    return;
  }
  handle(msg as Request).then(
    (data) => respond({ data }),
    (e) => respond({ error: errText(e) }),
  );
  return true; // async response
});

// ---- startup ---------------------------------------------------------------

async function start(): Promise<void> {
  await loadCache();
  await probeModel();
  if (!fb) {
    await onUser(null);
    return;
  }
  await fetchConfig().catch((e) => (lastError = `Remote Config: ${errText(e)}`));
  applyConfig();
  watchConfig(applyConfig);
  const loaded = nextRules();
  let chain = Promise.resolve(); // serialise account switches
  onAuthStateChanged(fb.auth, (u) => {
    chain = chain.then(() => onUser(u)).catch((e) => void (lastError = `Auth: ${errText(e)}`));
  });
  await loaded;
  void refreshStaleRules();
  setInterval(() => void refreshStaleRules(), DAY);
}

const ready = start().catch((e) => {
  lastError = `Engine start: ${errText(e)}`;
});
