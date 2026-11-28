import type { Post, Rule } from './types';

export type Prefilter =
  | { decision: 'hide'; ruleId: string; reason: string }
  | { decision: 'show' }
  | { decision: 'model' };

// Punctuation counts as a space, so "Avengers: Doomsday" matches "avengers doomsday" and "post-credits" matches "post credits".
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const isWordChar = (ch: string) => /[\p{L}\p{N}]/u.test(ch);

/**
 * Words that never mean one topic by themselves. The compiler moves them out of keywords/entities
 * into contextWords, and a pair of them alone ("leak" + "ending") never hides a post.
 */
const GENERIC = new Set(
  ('leak leaks leaked spoiler spoilers spoiled death deaths dies died dead dying kill kills killed ending endings ends end ' +
    'finale plot plots twist twists reveal reveals revealed secret secrets cameo cameos credits scene scenes trailer teaser ' +
    'return returns returning villain villains hero heroes theory theories episode chapter season movie film game show ' +
    'release rumor rumors rumour rumours news update updates character characters cast story post mid')
    .split(' '),
);

/** True if every word of `term` is generic (e.g. "post credits", "leaked"). */
export function isGeneric(term: string): boolean {
  const words = norm(term).split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => GENERIC.has(w));
}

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
 * Pure keyword stage. Tested against shared/testvectors.json.
 * A keyword or entity hides a post by itself. Context words are too generic or ambiguous to trust
 * alone ("leak", "ending", "doomsday"), so they hide only when two different ones appear together
 * and at least one of them is about the topic ("doomsday" + "leak" hides; "leak" + "ending" doesn't).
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
    const context = [...new Set((rule.compiled?.contextWords ?? []).map(norm))].filter((w) => hasTerm(text, w));
    const topical = context.find((w) => !isGeneric(w));
    if (topical && context.length >= 2) {
      return { decision: 'hide', ruleId: rule.id, reason: `Matches: ${topical} + ${context.find((w) => w !== topical)}` };
    }
  }
  return { decision: needsModel ? 'model' : 'show' };
}
