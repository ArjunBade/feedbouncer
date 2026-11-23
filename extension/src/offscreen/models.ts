// All Firebase AI Logic usage lives here.
//   classifier — on-device only (Gemini Nano). Sees every post. Never falls back to cloud.
//   compiler   — cloud + Google Search grounding. Sees only the rule text the user typed.
//   fixer      — cloud preferred. Sees only posts the user explicitly confirmed sending.
import { getGenerativeModel, InferenceMode, InferenceSource, type GenerativeModel } from 'firebase/ai';
import type { Config } from '../shared/config';
import type { Flagged } from '../shared/messages';
import { parseCompiled, render } from '../shared/prompts';
import type { CompiledRule, Post, Rule } from '../shared/types';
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
      ruleId: { type: ['string', 'null'] },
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

// ---- compiler (cloud + Google Search) --------------------------------------

export async function compile(ruleText: string, cfg: Config) {
  const prompt = render(cfg.compiler_prompt, { ruleText });
  let response;
  let grounded = true;
  let groundingNote: string | undefined;
  try {
    const model = getGenerativeModel(ai(), { model: cfg.cloud_model, tools: [{ googleSearch: {} }] });
    ({ response } = await model.generateContent(prompt));
  } catch (e) {
    // Search grounding has its own quota. If only that is exhausted, still compile the rule
    // (without live facts) rather than failing; the rule is marked as not grounded.
    const msg = e instanceof Error ? e.message : String(e);
    if (!/429|quota|RESOURCE_EXHAUSTED|exceeded/i.test(msg)) throw e;
    grounded = false;
    groundingNote = `Search failed: ${msg.slice(0, 200)}`; // keep the real cause visible
    ({ response } = await getGenerativeModel(ai(), { model: cfg.cloud_model }).generateContent(prompt));
  }
  const { compiled, type } = parseCompiled(response.text());
  // Present only when the model actually searched. Must be rendered next to the compiled rule.
  const searchEntryPointHtml = response.candidates?.[0]?.groundingMetadata?.searchEntryPoint?.renderedContent;
  if (grounded && !searchEntryPointHtml) {
    grounded = false;
    groundingNote = 'The model answered without using Google Search.';
  }
  return { compiled, type: type ?? 'topic', searchEntryPointHtml, grounded, groundingNote };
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
  const { response } = await model.generateContent(prompt);
  return parseCompiled(response.text()).compiled;
}
