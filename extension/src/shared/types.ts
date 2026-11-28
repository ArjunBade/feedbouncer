export type Site = 'x' | 'reddit' | 'youtube';
export type WebSite = Site;

export interface Post {
  id: string;
  site: Site;
  author: string;
  text: string;
  linkTitle?: string;
  alt?: string;
  subreddit?: string; // reddit only, lowercase, no "r/"
}

export type RuleType = 'spoiler' | 'topic' | 'mood';

export interface CompiledRule {
  keywords: string[]; // lowercase, matched as whole words/phrases; one hit hides the post
  entities: string[]; // names, titles, chapter/episode markers; one hit hides the post
  contextWords?: string[]; // lowercase; generic or ambiguous ("leak", "ending", "doomsday"): hide only when 2 different ones appear
  subreddits?: string[]; // lowercase, no "r/": every post in these is hidden
  hideExamples: string[];
  showExamples: string[];
  summary: string; // one line, shown to user
}

export interface Rule {
  id: string;
  text: string;
  type: RuleType;
  enabled: boolean;
  version: number; // bump on any change → invalidates cache
  compiled?: CompiledRule;
  compiledAt?: number;
  searchEntryPointHtml?: string;
  grounded?: boolean; // true = compiled with Google Search results
  sourcePages?: string[]; // fallback when Search is unavailable: pages read with URL context
  groundingNote?: string; // why there are no Search results (shown on hover only)
  edited?: boolean; // keywords changed by hand or by the Rule Fixer: auto-refresh merges instead of replacing
}

export interface Verdict {
  postId: string;
  hide: boolean;
  ruleId?: string;
  reason?: string;
  source: 'cache' | 'keyword' | 'on-device';
  ruleVersions: string; // e.g. "r1:3,r2:1"
}

export interface Settings {
  enabledSites: WebSite[];
  sensitivity: 'balanced' | 'strict';
}

/** CSS selectors for one site. Data only (comes from Remote Config), never code. */
export type SiteSelectors = Record<string, string>;
export type AllSelectors = Record<WebSite, SiteSelectors>;

/** 'on-device' = Gemini Nano classifies; 'keyword-only' = no local model, prefilter only. */
export type EngineStatus = 'on-device' | 'keyword-only';

export function ruleVersions(rules: Rule[]): string {
  return rules
    .filter((r) => r.enabled)
    .map((r) => `${r.id}:${r.version}`)
    .sort()
    .join(',');
}

/** One per site (content/adapters/*). Built from selector data. */
export interface Adapter {
  findPosts(root: ParentNode): Element[];
  extract(el: Element): Post | null;
}

/** Local-only counters: day (YYYY-MM-DD) → ruleId → site → posts hidden. No content. */
export type Stats = Record<string, Record<string, Record<string, number>>>;
