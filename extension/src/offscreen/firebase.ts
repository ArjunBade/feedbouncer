import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { CustomProvider, initializeAppCheck } from 'firebase/app-check';
import { getAI, GoogleAIBackend } from 'firebase/ai';
import { getAuth } from 'firebase/auth/web-extension';
import { getFirestore } from 'firebase/firestore';
import { activate, fetchAndActivate, getNumber, getRemoteConfig, getString, onConfigUpdate } from 'firebase/remote-config';
import { DEFAULTS, type Config } from '../shared/config';

// Injected by build.mjs from the repo-root .env (never committed).
declare const __FB_CONFIG__: FirebaseOptions | null;
declare const __APPCHECK_DEBUG_TOKEN__: string;

function init() {
  if (!__FB_CONFIG__) return null; // build without .env → keyword-only, local rules
  const app = initializeApp(__FB_CONFIG__);

  if (__APPCHECK_DEBUG_TOKEN__) {
    // Debug-token flow: the SDK exchanges the token itself and never calls the provider.
    // (reCAPTCHA providers would load remote scripts, which MV3 forbids.)
    (self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN = __APPCHECK_DEBUG_TOKEN__;
    initializeAppCheck(app, {
      provider: new CustomProvider({
        getToken: () => Promise.reject(new Error('App Check: only the debug token flow is supported')),
      }),
      isTokenAutoRefreshEnabled: true,
    });
  }

  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis = 0; // fetched only on engine start / manual refresh / realtime update
  rc.defaultConfig = { ...DEFAULTS };

  return {
    app,
    auth: getAuth(app),
    db: getFirestore(app),
    rc,
    ai: getAI(app, { backend: new GoogleAIBackend() }),
  };
}

export const fb = init();

/** Current config: Remote Config values where valid, bundled defaults otherwise. */
export function readConfig(): Config {
  if (!fb) return DEFAULTS;
  const out: Record<string, string | number> = { ...DEFAULTS };
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (typeof def === 'number') {
      const n = getNumber(fb.rc, key);
      if (Number.isFinite(n) && n > 0) out[key] = n;
    } else {
      const s = getString(fb.rc, key);
      if (s) out[key] = s;
    }
  }
  return out as Config;
}

export async function fetchConfig(): Promise<void> {
  if (fb) await fetchAndActivate(fb.rc);
}

/** Realtime Remote Config: apply console changes without reinstalling the extension. */
export function watchConfig(onChange: () => void): void {
  if (!fb) return;
  const rc = fb.rc;
  onConfigUpdate(rc, {
    next: () => void activate(rc).then(onChange, () => {}),
    error: () => {},
    complete: () => {},
  });
}
