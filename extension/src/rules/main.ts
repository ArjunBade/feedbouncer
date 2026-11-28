import { $, h } from '../shared/dom';
import { callEngine, type EngineState, type Flagged, type LogEntry, type Request } from '../shared/messages';
import type { Rule, RuleType, Settings, Stats, WebSite } from '../shared/types';

const SITES: WebSite[] = ['x', 'reddit', 'youtube'];
const TYPES: RuleType[] = ['spoiler', 'topic', 'mood'];

let state: EngineState;
const message = $('message');

/** Run an engine request, then re-render. Errors (e.g. compile failed) are shown, not thrown. */
async function run(req: Request, busyText = 'Working…'): Promise<void> {
  message.className = 'muted';
  message.textContent = busyText;
  document.body.style.cursor = 'progress';
  try {
    state = await callEngine(req);
    message.textContent = '';
  } catch (e) {
    message.className = 'warn';
    message.textContent = e instanceof Error ? e.message : String(e);
    state = await callEngine({ op: 'state' }).catch(() => state);
  } finally {
    document.body.style.cursor = '';
  }
  render();
}

function render(): void {
  if (!state) return;
  $('status').textContent = [
    state.status === 'on-device' ? 'On-device AI is on (Gemini Nano)' : 'Keyword-only mode: no on-device model',
    state.lastBatchMs !== null ? `last batch ${state.lastBatchMs} ms` : '',
    state.configured ? `Rules compiled by ${state.cloudModel}` : 'No Firebase config in this build',
    state.user ? `signed in as ${state.user}` : 'not signed in — rules stay on this browser',
  ]
    .filter(Boolean)
    .join(' · ');
  if (state.error && !message.textContent) {
    message.className = 'warn';
    message.textContent = state.error;
  }

  $('rules').replaceChildren(
    ...(state.rules.length ? state.rules.map(ruleCard) : [h('p', { class: 'muted' }, 'No rules yet. Add one above.')]),
  );

  $('sites').replaceChildren(
    ...SITES.map((site) =>
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: state.settings.enabledSites.includes(site),
          onchange: (e) => {
            const on = (e.target as HTMLInputElement).checked;
            const enabledSites = SITES.filter((s) => (s === site ? on : state.settings.enabledSites.includes(s)));
            void run({ op: 'setSettings', settings: { ...state.settings, enabledSites } });
          },
        }),
        site === 'x' ? 'X' : site === 'reddit' ? 'Reddit' : 'YouTube',
      ),
    ),
    h(
      'label',
      { class: 'check' },
      'When the model is unsure:',
      h(
        'select',
        {
          value: state.settings.sensitivity,
          onchange: (e) =>
            void run({ op: 'setSettings', settings: { ...state.settings, sensitivity: (e.target as HTMLSelectElement).value as Settings['sensitivity'] } }),
        },
        h('option', { value: 'balanced', selected: state.settings.sensitivity === 'balanced' }, 'show the post'),
        h('option', { value: 'strict', selected: state.settings.sensitivity === 'strict' }, 'hide the post'),
      ),
    ),
  );
  void renderStats();
}

/** One quiet line on where the rule's current facts came from; the full reason is on hover. */
function liveFactsLine(rule: Rule): HTMLElement | null {
  if (!rule.compiled || rule.searchEntryPointHtml) return null; // Search suggestions below say it already
  const hosts = [...new Set((rule.sourcePages ?? []).map((u) => new URL(u).hostname.replace(/^www\./, '')))];
  const text = hosts.length
    ? `Live facts from ${hosts.join(', ')}.`
    : rule.grounded === false
      ? 'Compiled from the model’s own knowledge, without live facts.'
      : null;
  return text ? h('p', { class: 'muted', title: rule.groundingNote ?? '' }, text) : null;
}

function ruleCard(rule: Rule): HTMLElement {
  const text = h('input', { type: 'text', value: rule.text, class: 'grow', maxLength: 200 });
  const keywords = h('input', { type: 'text', value: (rule.compiled?.keywords ?? []).join(', '), class: 'grow', placeholder: 'keywords, comma separated' });
  const context = h('input', { type: 'text', value: (rule.compiled?.contextWords ?? []).join(', '), class: 'grow', placeholder: 'e.g. leak, ending, cameo' });
  const card = h(
    'div',
    { class: 'card' },
    h(
      'div',
      { class: 'row' },
      h('input', { type: 'checkbox', checked: rule.enabled, title: 'Enabled', onchange: () => void run({ op: 'patchRule', id: rule.id, patch: { enabled: !rule.enabled } }) }),
      text,
      h(
        'select',
        { title: 'Rule type', onchange: (e) => void run({ op: 'patchRule', id: rule.id, patch: { type: (e.target as HTMLSelectElement).value as RuleType } }) },
        ...TYPES.map((t) => h('option', { value: t, selected: rule.type === t }, t)),
      ),
    ),
    rule.compiled
      ? h('p', {}, rule.compiled.summary || 'Compiled.')
      : h('p', { class: 'warn' }, 'Not compiled yet — add keywords by hand or press Recompile.'),
    h('label', { class: 'muted hint' }, 'Hide when any of these appear'),
    h('div', { class: 'row' }, keywords),
    h('label', { class: 'muted hint' }, 'Hide only when two of these appear together, one of them about the topic'),
    h('div', { class: 'row' }, context),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        { onclick: () => void run({ op: 'patchRule', id: rule.id, patch: { keywords: keywords.value.split(','), contextWords: context.value.split(',') } }) },
        'Save words',
      ),
    ),
    liveFactsLine(rule),
    rule.compiled?.entities.length ? h('p', { class: 'muted' }, `Also matches: ${rule.compiled.entities.join(' · ')}`) : null,
  );

  // Google Search suggestions must be shown wherever the grounded result is shown.
  // Rendered verbatim inside a shadow root so its CSS can't leak; page CSP blocks any script.
  if (rule.searchEntryPointHtml) {
    const host = h('div', {});
    host.attachShadow({ mode: 'open' }).innerHTML = rule.searchEntryPointHtml;
    card.append(host);
  }

  card.append(
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'pill' }, `v${rule.version}`),
      h('span', { class: 'muted grow' }, rule.compiledAt ? `compiled ${new Date(rule.compiledAt).toLocaleString()}` : ''),
      h('button', { onclick: () => void run({ op: 'saveRule', id: rule.id, text: text.value }, 'Compiling in the cloud…') }, 'Recompile'),
      h('button', { onclick: () => void openFixer(rule) }, 'Fix…'),
      h('button', { onclick: () => confirm(`Delete rule “${rule.text}”?`) && void run({ op: 'deleteRule', id: rule.id }) }, 'Delete'),
    ),
  );
  return card;
}

// ---- Rule Fixer: user picks misclassified posts → explicit confirmation → cloud ----

async function openFixer(rule: Rule): Promise<void> {
  const log = await callEngine<LogEntry[]>({ op: 'recentLog' });
  const hidden = log.filter((e) => e.verdict.hide && e.verdict.ruleId === rule.id).slice(-25);
  const shown = log.filter((e) => !e.verdict.hide).slice(-25);
  const picks: { box: HTMLInputElement; flagged: Flagged }[] = [];
  const item = (entry: LogEntry, expected: Flagged['expected']) => {
    const box = h('input', { type: 'checkbox' });
    picks.push({ box, flagged: { text: entry.post.text, expected } });
    return h('label', { class: 'check' }, box, h('span', {}, entry.post.text.slice(0, 220)));
  };

  $('fixer-title').textContent = `Fix rule: ${rule.text}`;
  $('fixer-list').replaceChildren(
    h('p', {}, h('b', {}, 'Hidden by this rule — tick the ones that should have been shown')),
    ...(hidden.length ? hidden.map((e) => item(e, 'show')) : [h('p', { class: 'muted' }, 'Nothing hidden by this rule in this browser session.')]),
    h('p', {}, h('b', {}, 'Shown — tick the ones this rule should have hidden')),
    ...(shown.length ? shown.map((e) => item(e, 'hide')) : [h('p', { class: 'muted' }, 'No recent posts. Scroll a feed first.')]),
  );
  $('fixer-send').onclick = () => {
    const flagged = picks.filter((p) => p.box.checked).map((p) => p.flagged);
    if (!flagged.length) return;
    if (!confirm(`Send these ${flagged.length} posts to the cloud to improve this rule?`)) return;
    $('fixer').hidden = true;
    void run({ op: 'fixRule', id: rule.id, flagged }, 'Improving rule in the cloud…');
  };
  $('fixer').hidden = false;
  $('fixer').scrollIntoView({ behavior: 'smooth' });
}
$('fixer-cancel').onclick = () => ($('fixer').hidden = true);

// ---- Local stats (counts only) ---------------------------------------------

async function renderStats(): Promise<void> {
  const stats = ((await chrome.storage.local.get('stats')).stats ?? {}) as Stats;
  const days = Object.keys(stats).sort().slice(-7);
  const rows = state.rules
    .map((rule) => {
      const perSite = SITES.map((site) => days.reduce((sum, d) => sum + (stats[d]?.[rule.id]?.[site] ?? 0), 0));
      return { rule, perSite, total: perSite.reduce((a, b) => a + b, 0) };
    })
    .filter((r) => r.total > 0);
  $('stats').replaceChildren(
    rows.length
      ? h(
          'table',
          {},
          h('tr', {}, h('th', {}, 'Rule'), h('th', {}, 'X'), h('th', {}, 'Reddit'), h('th', {}, 'YouTube'), h('th', {}, 'Total')),
          ...rows.map((r) => h('tr', {}, h('td', {}, r.rule.text), ...r.perSite.map((n) => h('td', {}, String(n))), h('td', {}, String(r.total)))),
        )
      : h('p', { class: 'muted' }, 'Nothing hidden yet. Counts only — no post content is ever stored.'),
  );
}

$<HTMLFormElement>('add').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('rule-text');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  void run({ op: 'saveRule', text }, 'Compiling in the cloud (Gemini + Google Search)…');
});
$('refresh-config').onclick = () => void run({ op: 'refreshConfig' }, 'Fetching Remote Config…');

void run({ op: 'state' }, 'Loading…');
