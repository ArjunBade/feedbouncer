import { CLASSIFIER_PROMPT, COMPILER_PROMPT, FIXER_PROMPT, SOURCES_PROMPT } from './prompts.ts';
import type { AllSelectors, Settings } from './types';

/**
 * Bump whenever DEFAULT_SELECTORS change. A Remote Config `site_selectors` value with a lower `v`
 * (e.g. an old template still published in the console) is ignored, so it can't undo newer selectors.
 */
export const SELECTORS_VERSION = 2;

/** Bundled selector defaults. Overridable from Remote Config key `site_selectors`. */
export const DEFAULT_SELECTORS: AllSelectors = {
  x: {
    post: 'article[data-testid="tweet"]',
    text: '[data-testid="tweetText"]',
    idLink: 'a[href*="/status/"]',
    author: '[data-testid="User-Name"]',
    image: '[data-testid="tweetPhoto"] img[alt]',
    card: '[data-testid="card.wrapper"]',
  },
  reddit: {
    post: 'shreddit-post',
    titleAttr: 'post-title',
    authorAttr: 'author',
    subredditAttr: 'subreddit-prefixed-name',
    body: '[slot="text-body"]',
  },
  youtube: {
    post: 'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-grid-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model',
    title: '#video-title, .yt-lockup-metadata-view-model__title, .shortsLockupViewModelHostMetadataTitle, h3 a',
    link: 'a[href*="watch?v="], a[href*="/shorts/"]',
    author: 'ytd-channel-name, .yt-content-metadata-view-model__metadata-row',
  },
};

/** Remote Config keys + in-app defaults (mirrors firebase/remoteconfig.template.json). */
export const DEFAULTS = {
  cloud_model: 'gemini-3.5-flash-lite',
  batch_size: 5,
  prefetch_margin_px: 2000,
  max_post_chars: 400,
  rule_refresh_days_spoiler: 3,
  rule_refresh_days_other: 30,
  classifier_prompt: CLASSIFIER_PROMPT,
  compiler_prompt: COMPILER_PROMPT,
  fixer_prompt: FIXER_PROMPT,
  sources_prompt: SOURCES_PROMPT,
  site_selectors: JSON.stringify({ v: SELECTORS_VERSION, ...DEFAULT_SELECTORS }),
};
export type Config = typeof DEFAULTS;

export const DEFAULT_SETTINGS: Settings = {
  enabledSites: ['x', 'reddit', 'youtube'],
  sensitivity: 'balanced',
};

export const CACHE_CAP = 5000;
export const RECENT_LOG_CAP = 200;
