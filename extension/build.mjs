// esbuild: content script = one IIFE file; everything else = ESM.
// Usage: node build.mjs [--prod]
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

const prod = process.argv.includes('--prod');

// Firebase web config + App Check debug token come from the repo-root .env (gitignored).
const env = {};
if (existsSync('../.env')) {
  for (const line of readFileSync('../.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const fbConfig = env.FIREBASE_API_KEY
  ? {
      apiKey: env.FIREBASE_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN,
      projectId: env.FIREBASE_PROJECT_ID,
      storageBucket: env.FIREBASE_STORAGE_BUCKET,
      messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID,
      appId: env.FIREBASE_APP_ID,
    }
  : null;
if (!fbConfig) console.warn('! No FIREBASE_API_KEY in ../.env — building in keyword-only/local mode (no cloud compile, no sync).');
else if (!env.APPCHECK_DEBUG_TOKEN) console.warn('! No APPCHECK_DEBUG_TOKEN in ../.env — cloud calls fail if App Check is enforced.');

const common = {
  bundle: true,
  minify: prod,
  sourcemap: !prod,
  target: 'chrome138',
  logLevel: 'info',
  define: {
    __FB_CONFIG__: JSON.stringify(fbConfig),
    __APPCHECK_DEBUG_TOKEN__: JSON.stringify(env.APPCHECK_DEBUG_TOKEN ?? ''),
  },
};

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

await build({ ...common, entryPoints: { 'content/index': 'src/content/index.ts' }, outdir: 'dist', format: 'iife' });
await build({
  ...common,
  entryPoints: {
    'background/sw': 'src/background/sw.ts',
    'offscreen/engine': 'src/offscreen/engine.ts',
    'onboarding/main': 'src/onboarding/main.ts',
    'rules/main': 'src/rules/main.ts',
    'eval/main': 'src/eval/main.ts',
  },
  outdir: 'dist',
  format: 'esm',
  splitting: true, // share one copy of the Firebase SDK between engine and onboarding
  chunkNames: 'chunks/[name]-[hash]',
});

cpSync('manifest.json', 'dist/manifest.json');
cpSync('src/content/content.css', 'dist/content/content.css');
cpSync('src/shared/pages.css', 'dist/pages.css');
cpSync('src/offscreen/offscreen.html', 'dist/offscreen/offscreen.html');
for (const page of ['onboarding', 'rules', 'eval']) cpSync(`src/${page}/index.html`, `dist/${page}/index.html`);
cpSync('../eval/posts.jsonl', 'dist/eval-data/posts.jsonl');
cpSync('../eval/rules.json', 'dist/eval-data/rules.json');
console.log(`Built extension/dist (${prod ? 'production' : 'development'}). Load it unpacked from chrome://extensions.`);
