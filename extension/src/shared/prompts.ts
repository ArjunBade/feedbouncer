import { isGeneric } from './prefilter.ts';
import type { CompiledRule, RuleType } from './types';

// Default prompts. The same keys live in Remote Config so they can be tuned live.

export const CLASSIFIER_PROMPT = `You filter social media posts for a user. For each post decide if ANY rule says to hide it.
Rules:
{{#rules}}- [{{id}}] ({{type}}) {{text}}. Signals: {{summary}}. Hide like: {{hideExamples|first2}}. Keep like: {{showExamples|first2}}.
{{/rules}}
Posts:
{{#posts}}<post id="{{id}}">{{text}}</post>
{{/posts}}
Return a JSON array, one item per post: {"id","hide":true|false,"ruleId":string|null,"reason":"<=8 words"}.
When unsure, hide=false.`;

export const COMPILER_PROMPT = `A user wants to filter their social feed with this rule: "{{ruleText}}".
Use Google Search for current facts (latest chapters/episodes, new names, recent events) when relevant.
Return ONLY JSON:
{"type":"spoiler|topic|mood",
 "keywords":[<=30 lowercase terms that on their own clearly mean this topic: full titles, unique names, chapter/episode markers],
 "entities":[<=30 unique names of people, characters, places, titles that only appear in posts about this topic],
 "contextWords":[<=30 lowercase words that are too generic or ambiguous on their own (e.g. leak, ending, dies, cameo, post credits, a short title like doomsday, a franchise like marvel); a post is hidden only when two of them appear together],
 "subreddits":[<=10 lowercase names without r/, ONLY communities dedicated to this topic, never broad ones],
 "hideExamples":[5 short realistic posts to hide],"showExamples":[5 similar posts to keep],
 "summary":"one line",
 "sources":[<=3 public https URLs most likely to list the latest facts, e.g. the topic's wiki or Wikipedia pages; [] for mood rules]}
Never put generic words (leak, spoiler, death, ending, plot, reveal, cameo, trailer) or words with other common meanings in keywords or entities: they would hide unrelated posts. Use contextWords for them.
For mood rules (e.g. rage bait) keywords may be empty; describe the pattern in summary.`;

export const SOURCES_PROMPT = `A user filters their social feed with this rule: "{{ruleText}}".
A first draft of the filter, written from memory, is: {{compiledJson}}
Read these pages for current facts (latest chapters/episodes, new names, recent events):
{{urls}}
Update the draft with what the pages say: keep terms that are still right and add new ones.
Return ONLY JSON in the same shape as the draft.`;

export const FIXER_PROMPT = `Rule: "{{ruleText}}". Current compiled rule: {{compiledJson}}.
These posts were classified wrongly: {{flaggedPosts}}.
Return an improved compiled rule in the same JSON shape.`;

type Data = Record<string, unknown>;

function fill(tpl: string, data: Data): string {
  return tpl.replace(/\{\{(\w+)(?:\|first(\d+))?\}\}/g, (whole, key: string, n?: string) => {
    const v = data[key];
    if (v === undefined || v === null) return key in data ? '' : whole;
    if (Array.isArray(v)) return (n ? v.slice(0, Number(n)) : v).map((s) => JSON.stringify(s)).join(' | ');
    return String(v);
  });
}

/**
 * Tiny mustache subset: {{key}}, {{list|first2}}, {{#items}}…{{/items}}.
 * Top-level keys are filled first, then sections, so text inserted by a section
 * (post content) is never re-scanned for placeholders.
 */
export function render(tpl: string, data: Data): string {
  return fill(tpl, data).replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, key: string, inner: string) =>
    ((data[key] as Data[] | undefined) ?? []).map((item) => fill(inner, item)).join(''),
  );
}

// ---- parsing the compiler/fixer answer ---------------------------------------

const RULE_TYPES: RuleType[] = ['spoiler', 'topic', 'mood'];

function strings(v: unknown, cap: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, cap);
}

/** Validate model JSON into a CompiledRule. Grounded calls can't use responseSchema, so we parse text. */
export function parseCompiled(text: string): { compiled: CompiledRule; type?: RuleType; sources: string[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Compiler returned no JSON');
  const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  const keywords = strings(raw.keywords, 30).map((k) => k.toLowerCase());
  const entities = strings(raw.entities, 30);
  const given = strings(raw.contextWords, 30).map((w) => w.toLowerCase());
  const demoted = [...keywords, ...entities].filter(isGeneric).map((w) => w.toLowerCase());
  const contextWords = [...new Set([...given, ...demoted])].slice(0, 40);
  const compiled: CompiledRule = {
    keywords: keywords.filter((k) => !isGeneric(k)),
    entities: entities.filter((e) => !isGeneric(e)),
    contextWords,
    subreddits: strings(raw.subreddits, 10).map((s) => s.toLowerCase().replace(/^\/?r\//, '')),
    hideExamples: strings(raw.hideExamples, 5),
    showExamples: strings(raw.showExamples, 5),
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 240) : '',
  };
  if (!compiled.summary && !compiled.keywords.length && !compiled.entities.length) {
    throw new Error('Compiler returned an empty rule');
  }
  const type = RULE_TYPES.find((t) => t === raw.type);
  return { compiled, type, sources: strings(raw.sources, 5) };
}
