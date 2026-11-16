import { FEED_PORT, type ContentMsg, type EngineMsg } from '../shared/messages';
import type { Adapter, SiteSelectors, Stats, WebSite } from '../shared/types';
import { create as reddit } from './adapters/reddit';
import { create as x } from './adapters/x';
import { create as youtube } from './adapters/youtube';
import { Watcher } from './watcher';

const adapters: Record<WebSite, (sel: SiteSelectors) => Adapter> = { x, reddit, youtube };
const host = location.hostname;
const site: WebSite = host.endsWith('reddit.com') ? 'reddit' : host.endsWith('youtube.com') ? 'youtube' : 'x';

let port: chrome.runtime.Port | null = null;

const watcher = new Watcher(adapters[site], post, countHide);

function post(msg: ContentMsg): void {
  try {
    port?.postMessage(msg);
  } catch {
    // engine went away; onDisconnect reconnects
  }
}

async function connect(): Promise<void> {
  if (!chrome.runtime?.id) return; // extension was reloaded; this script is orphaned
  try {
    await chrome.runtime.sendMessage({ target: 'sw' }); // make sure the offscreen engine exists
    port = chrome.runtime.connect({ name: FEED_PORT });
  } catch {
    setTimeout(connect, 2000);
    return;
  }
  port.onMessage.addListener((msg: EngineMsg) => {
    if (msg.type === 'config') watcher.setConfig(msg);
    else watcher.onVerdicts(msg.verdicts);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
    watcher.setConfig(null); // uncover everything rather than leave posts stuck on "Checking…"
    setTimeout(connect, 2000);
  });
  post({ type: 'hello', site });
}

// ---- local stats: counts only (rule × site × day), never content ------------

const pending: Record<string, number> = {};
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function countHide(ruleId: string): void {
  pending[ruleId] = (pending[ruleId] ?? 0) + 1;
  flushTimer ??= setTimeout(flushStats, 2000);
}

async function flushStats(): Promise<void> {
  flushTimer = undefined;
  if (!chrome.runtime?.id) return;
  const day = new Date().toISOString().slice(0, 10);
  const stats = ((await chrome.storage.local.get('stats')).stats ?? {}) as Stats;
  const today = (stats[day] ??= {});
  for (const [ruleId, n] of Object.entries(pending)) {
    const perSite = (today[ruleId] ??= {});
    perSite[site] = (perSite[site] ?? 0) + n;
    delete pending[ruleId];
  }
  for (const old of Object.keys(stats).sort().slice(0, -30)) delete stats[old]; // keep 30 days
  await chrome.storage.local.set({ stats });
}

void connect();
