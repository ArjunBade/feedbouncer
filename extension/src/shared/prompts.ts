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
{"type":"spoiler|topic|mood","keywords":[...<=30, lowercase],"entities":[...<=30],
 "subreddits":[<=10 lowercase names without r/, ONLY communities dedicated to this topic, never broad ones],
 "hideExamples":[5 short realistic posts to hide],"showExamples":[5 similar posts to keep],
 "summary":"one line"}
For mood rules (e.g. rage bait) keywords may be empty; describe the pattern in summary.`;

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
export function parseCompiled(text: string): { compiled: CompiledRule; type?: RuleType } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Compiler returned no JSON');
  const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  const compiled: CompiledRule = {
    keywords: strings(raw.keywords, 30).map((k) => k.toLowerCase()),
    entities: strings(raw.entities, 30),
    subreddits: strings(raw.subreddits, 10).map((s) => s.toLowerCase().replace(/^\/?r\//, '')),
    hideExamples: strings(raw.hideExamples, 5),
    showExamples: strings(raw.showExamples, 5),
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 240) : '',
  };
  if (!compiled.summary && !compiled.keywords.length && !compiled.entities.length) {
    throw new Error('Compiler returned an empty rule');
  }
  const type = RULE_TYPES.find((t) => t === raw.type);
  return { compiled, type };
}
