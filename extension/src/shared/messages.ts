import type { EngineStatus, Post, Rule, RuleType, Settings, SiteSelectors, Verdict, WebSite } from './types';

// ---- content script <-> engine (long-lived port) ---------------------------

export const FEED_PORT = 'fb-feed';

export type ContentMsg =
  | { type: 'hello'; site: WebSite }
  | { type: 'posts'; items: { post: Post; priority: number }[] }
  | { type: 'pause' };

export interface FeedConfig {
  type: 'config';
  enabled: boolean; // site enabled and at least one rule on
  selectors: SiteSelectors;
  prefetchMarginPx: number;
  failClosed: boolean; // cover posts while the model is deciding (spoiler rules)
  ruleVersions: string;
  blockedSubreddits?: string[]; // reddit: cover the whole /r/<name> page
}
export type EngineMsg = FeedConfig | { type: 'verdicts'; verdicts: Verdict[] };

// ---- extension pages -> engine (request/response) --------------------------

export interface EngineState {
  configured: boolean; // Firebase config baked into this build
  user: string | null; // signed-in email
  status: EngineStatus;
  rules: Rule[];
  settings: Settings;
  cloudModel: string;
  lastBatchMs: number | null;
  error?: string;
}

export interface LogEntry {
  post: Post;
  verdict: Verdict;
}
export interface Flagged {
  text: string;
  expected: 'hide' | 'show';
}
export interface EvalResult {
  verdicts: Verdict[];
  ms: number; // model time for this batch (0 if keyword only)
}

export type Request =
  | { op: 'state' }
  | { op: 'signIn' | 'signUp'; email: string; password: string }
  | { op: 'signOut' }
  | { op: 'saveRule'; id?: string; text: string }
  | { op: 'patchRule'; id: string; patch: { enabled?: boolean; type?: RuleType; keywords?: string[]; contextWords?: string[] } }
  | { op: 'deleteRule'; id: string }
  | { op: 'setSettings'; settings: Settings }
  | { op: 'recentLog' }
  | { op: 'fixRule'; id: string; flagged: Flagged[] }
  | { op: 'evalBatch'; posts: Post[]; rules: Rule[] }
  | { op: 'recheckModel' }
  | { op: 'refreshConfig' };

/** Ask the service worker to make sure the offscreen engine exists. */
export async function ensureEngine(): Promise<void> {
  const r = await chrome.runtime.sendMessage({ target: 'sw' });
  if (!r?.ok) throw new Error(r?.error ?? 'Engine did not start');
}

/** Call the offscreen engine from an extension page. */
export async function callEngine<T = EngineState>(req: Request): Promise<T> {
  await ensureEngine();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', ...req });
  if (!r) throw new Error('Engine did not answer');
  if (r.error) throw new Error(r.error);
  return r.data as T;
}
