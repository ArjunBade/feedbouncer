import type { Post, Rule } from './types';

export type Prefilter =
  | { decision: 'hide'; ruleId: string; reason: string }
  | { decision: 'show' }
  | { decision: 'model' };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const isWordChar = (ch: string) => /[\p{L}\p{N}]/u.test(ch);

/** True if `term` occurs in `text` as a whole word/phrase (both already normalised). */
export function hasTerm(text: string, term: string): boolean {
  if (!term) return false;
  for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + 1)) {
    const before = i > 0 ? text[i - 1] : '';
    const after = i + term.length < text.length ? text[i + term.length] : '';
    if (!(before && isWordChar(before)) && !(after && isWordChar(after))) return true;
  }
  return false;
}

/**
 * Pure keyword stage. Must stay in lock-step with the Kotlin port
 * (android/.../Prefilter.kt); both are tested against shared/testvectors.json.
 */
export function prefilter(post: Post, rules: Rule[]): Prefilter {
  const text = norm([post.text, post.linkTitle ?? '', post.alt ?? ''].join(' '));
  const sub = post.subreddit?.toLowerCase();
  let needsModel = false;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.type === 'mood') needsModel = true;
    if (sub && rule.compiled?.subreddits?.some((s) => s.toLowerCase() === sub)) {
      return { decision: 'hide', ruleId: rule.id, reason: `Matches: r/${sub}` };
    }
    const terms = [...(rule.compiled?.keywords ?? []), ...(rule.compiled?.entities ?? [])];
    for (const raw of terms) {
      if (hasTerm(text, norm(raw))) {
        return { decision: 'hide', ruleId: rule.id, reason: `Matches: ${raw}` };
      }
    }
  }
  return { decision: needsModel ? 'model' : 'show' };
}
