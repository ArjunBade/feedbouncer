export type Site = 'x' | 'reddit' | 'youtube' | 'android-notif';
export type WebSite = Exclude<Site, 'android-notif'>;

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
  keywords: string[]; // lowercase, matched as whole words/phrases
  entities: string[]; // names, titles, chapter/episode markers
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
  grounded?: boolean; // false = compiled without Google Search results
  groundingNote?: string; // why: the search error, or "model didn't search"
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
