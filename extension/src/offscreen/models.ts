// All Firebase AI Logic usage lives here.
//   classifier — on-device only (Gemini Nano). Sees every post. Never falls back to cloud.
//   compiler   — cloud + Google Search grounding, URL context as the fallback. Sees only the rule text the user typed.
//   fixer      — cloud preferred. Sees only posts the user explicitly confirmed sending.
import { getGenerativeModel, InferenceMode, InferenceSource, URLRetrievalStatus, type GenerativeModel } from 'firebase/ai';
import type { Config } from '../shared/config';
import type { Flagged } from '../shared/messages';
import { parseCompiled, render } from '../shared/prompts';
import type { CompiledRule, Post, Rule, RuleType } from '../shared/types';
import { fb } from './firebase';

function ai() {
  if (!fb) throw new Error('Firebase is not configured in this build (see README: .env)');
  return fb.ai;
}

// ---- classifier (ONLY_ON_DEVICE) -------------------------------------------

/** JSON Schema handed to the Prompt API as responseConstraint → structured output. */
const VERDICTS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      hide: { type: 'boolean' },
      ruleId: { type: 'string' }, // plain string ("" = none): union types are a risk for the Prompt API's schema support
      reason: { type: 'string' },
    },
    required: ['id', 'hide', 'ruleId', 'reason'],
    additionalProperties: false,
  },
};

let classifier: GenerativeModel | undefined;

/** Also used by the onboarding page to call initializeDeviceModel() with identical options. */
export function getClassifier(): GenerativeModel {
  classifier ??= getGenerativeModel(ai(), {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: { promptOptions: { responseConstraint: VERDICTS_SCHEMA } },
  });
  return classifier;
}

/** Is Gemini Nano downloaded and ready? (Checked up front so we never block on a download.) */
export async function deviceModelAvailable(): Promise<boolean> {
  const lm = (globalThis as { LanguageModel?: { availability(): Promise<string> } }).LanguageModel;
  if (!fb || !lm) return false;
  try {
    return (await lm.availability()) === 'available';
  } catch {
    return false;
  }
}

export interface RawVerdict {
  hide: boolean;
  ruleId?: string;
  reason?: string;
}

/**
 * Classify a batch on-device. Returns one entry per post, `null` where the model's
 * answer was missing/invalid (caller shows the post — never block the feed on errors).
 * Throws if the on-device model can't run.
 */
export async function classify(posts: Post[], rules: Rule[], cfg: Config, strict: boolean): Promise<(RawVerdict | null)[]> {
  // Short aliases: a small model copies "r1"/"3" far more reliably than long ids.
  let prompt = render(cfg.classifier_prompt, {
    rules: rules.map((r, i) => ({
      id: `r${i + 1}`,
      type: r.type,
      text: r.text,
      summary: r.compiled?.summary ?? '',
      hideExamples: r.compiled?.hideExamples ?? [],
      showExamples: r.compiled?.showExamples ?? [],
    })),
    posts: posts.map((p, i) => ({
      id: String(i + 1),
      text: [p.text, p.linkTitle, p.alt].filter(Boolean).join(' — ').slice(0, cfg.max_post_chars).replace(/</g, '‹'),
    })),
  });
  if (strict) prompt += '\nSensitivity is strict: when unsure, hide=true.';

  const { response } = await getClassifier().generateContent(prompt);
  // Belt and braces for non-negotiable rule 1: only on-device answers are ever used.
  if (response.inferenceSource !== InferenceSource.ON_DEVICE) throw new Error('Classifier did not run on-device');

  const out: (RawVerdict | null)[] = posts.map(() => null);
  let items: unknown;
  try {
    items = JSON.parse(response.text());
  } catch {
    return out;
  }
  if (!Array.isArray(items)) return out;
  for (const item of items as Record<string, unknown>[]) {
    const idx = Number(item?.id) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= posts.length || typeof item.hide !== 'boolean') continue;
    const ruleIdx = typeof item.ruleId === 'string' ? Number(item.ruleId.replace(/^r/, '')) - 1 : -1;
    const rule = rules[ruleIdx] ?? (rules.length === 1 ? rules[0] : undefined);
    out[idx] = {
      hide: item.hide,
      ruleId: item.hide ? rule?.id : undefined,
      reason: item.hide && typeof item.reason === 'string' ? item.reason.slice(0, 80) : undefined,
    };
  }
  return out;
}

// ---- compiler (cloud + Google Search, URL context fallback) --------------------------------------

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One retry when the cloud model is briefly overloaded (500/503, "high demand"). */
async function generate(model: GenerativeModel, prompt: string) {
  try {
    return (await model.generateContent(prompt)).response;
  } catch (e) {
    if (!/\b50[03]\b|high demand|overloaded|UNAVAILABLE/i.test(errText(e))) throw e;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return (await model.generateContent(prompt)).response;
  }
}

const isQuota = (msg: string) => /429|quota|RESOURCE_EXHAUSTED|exceeded/i.test(msg);

/** After Search grounding hits its quota, skip it for a while instead of failing on every compile. */
const SEARCH_COOLDOWN_MS = 60 * 60 * 1000;
let searchBlockedUntil = 0;

export interface CompileResult {
  compiled: CompiledRule;
  type: RuleType;
  searchEntryPointHtml?: string; // Google Search suggestions; must be shown with the rule
  grounded: boolean; // true = Google Search results were used
  sourcePages?: string[]; // URL-context fallback: pages that were actually read
  groundingNote?: string; // why there are no live facts (shown on hover, not in the card)
}

/**
 * Compile a rule. Live facts come from, in order:
 *   1. Google Search grounding (the model finds pages itself),
 *   2. URL context on known pages (when Search is over quota): Wikipedia for the rule's main name plus
 *      the pages the model suggests; the model reads them and updates the draft,
 *   3. the model's own knowledge (a plain compile), if neither worked.
 * Only the rule text, the draft built from it, and public page URLs are sent.
 */
export async function compile(ruleText: string, cfg: Config): Promise<CompileResult> {
  const prompt = render(cfg.compiler_prompt, { ruleText });
  let searchNote: string;
  if (Date.now() < searchBlockedUntil) {
    searchNote = 'Google Search limit reached earlier; not retried yet.';
  } else {
    try {
      const response = await generate(getGenerativeModel(ai(), { model: cfg.cloud_model, tools: [{ googleSearch: {} }] }), prompt);
      const { compiled, type } = parseCompiled(response.text());
      // Present only when the model actually searched.
      const searchEntryPointHtml = response.candidates?.[0]?.groundingMetadata?.searchEntryPoint?.renderedContent;
      return {
        compiled,
        type: type ?? 'topic',
        searchEntryPointHtml,
        grounded: !!searchEntryPointHtml,
        groundingNote: searchEntryPointHtml ? undefined : 'The model decided this rule needed no search.',
      };
    } catch (e) {
      // Search grounding has its own quota. Only that error falls through to the fallbacks.
      const msg = errText(e);
      if (!isQuota(msg)) throw e;
      searchBlockedUntil = Date.now() + SEARCH_COOLDOWN_MS;
      searchNote = `Google Search limit reached: ${msg.slice(0, 200)}`;
    }
  }

  // Draft from the model's own knowledge. Also the final answer if reading pages fails.
  const draft = parseCompiled((await generate(getGenerativeModel(ai(), { model: cfg.cloud_model }), prompt)).text());
  const type = draft.type ?? 'topic';
  const plain: CompileResult = { compiled: draft.compiled, type, grounded: false, groundingNote: searchNote };
  if (type === 'mood') return plain; // patterns, not current facts: nothing to look up

  const urls = sourceUrls(draft.compiled.entities, draft.sources);
  if (!urls.length) return plain;
  try {
    const response = await generate(
      getGenerativeModel(ai(), { model: cfg.cloud_model, tools: [{ urlContext: {} }] }),
      render(cfg.sources_prompt, { ruleText, compiledJson: JSON.stringify({ type, ...draft.compiled }), urls: urls.join('\n') }),
    );
    const read = (response.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [])
      .filter((m) => m.urlRetrievalStatus === URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS && m.retrievedUrl)
      .map((m) => m.retrievedUrl as string);
    if (!read.length) return { ...plain, groundingNote: `${searchNote} None of these pages could be read: ${urls.join(', ')}` };
    const updated = parseCompiled(response.text());
    return { compiled: updated.compiled, type: updated.type ?? type, grounded: false, sourcePages: read, groundingNote: searchNote };
  } catch (e) {
    return { ...plain, groundingNote: `${searchNote} Reading pages failed: ${errText(e).slice(0, 200)}` };
  }
}

/** Wikipedia for the main name (reliable, always there) plus up to 3 pages the model suggested. */
function sourceUrls(entities: string[], suggested: string[]): string[] {
  const wiki = entities[0] ? [`https://en.wikipedia.org/wiki/${encodeURIComponent(entities[0].replace(/ /g, '_'))}`] : [];
  const valid = suggested.filter((u) => {
    try {
      return new URL(u).protocol === 'https:';
    } catch {
      return false;
    }
  });
  return [...new Set([...wiki, ...valid.slice(0, 3)])];
}

// ---- fixer (PREFER_IN_CLOUD) -----------------------------------------------

export async function fix(rule: Rule, flagged: Flagged[], cfg: Config): Promise<CompiledRule> {
  const model = getGenerativeModel(ai(), {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: { model: cfg.cloud_model },
  });
  const prompt = render(cfg.fixer_prompt, {
    ruleText: rule.text,
    compiledJson: JSON.stringify(rule.compiled ?? {}),
    flaggedPosts: JSON.stringify(flagged.map((f) => ({ post: f.text, shouldBe: f.expected }))),
  });
  return parseCompiled((await generate(model, prompt)).text()).compiled;
}
