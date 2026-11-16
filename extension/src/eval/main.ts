import { DEFAULTS } from '../shared/config';
import { $, h } from '../shared/dom';
import { callEngine, type EvalResult } from '../shared/messages';
import { prefilter } from '../shared/prefilter';
import type { Post, Rule, Verdict } from '../shared/types';

interface EvalPost {
  id: string;
  text: string;
  labels: Record<string, boolean>;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '—');

async function run(): Promise<void> {
  const progress = $('progress');
  const rules = (await (await fetch('../eval-data/rules.json')).json()) as Rule[];
  const lines = (await (await fetch('../eval-data/posts.jsonl')).text()).split('\n').filter((l) => l.trim());
  const set = lines.map((l) => JSON.parse(l) as EvalPost);

  const verdicts = new Map<string, Pick<Verdict, 'hide' | 'ruleId'>>();
  const forModel: Post[] = [];
  for (const p of set) {
    const post: Post = { id: p.id, site: 'x', author: '', text: p.text };
    const pre = prefilter(post, rules);
    if (pre.decision === 'model') forModel.push(post);
    else verdicts.set(p.id, pre.decision === 'hide' ? { hide: true, ruleId: pre.ruleId } : { hide: false });
  }
  const byKeyword = verdicts.size;

  const batchMs: number[] = [];
  let modelNote = '';
  for (let i = 0; i < forModel.length; i += DEFAULTS.batch_size) {
    const batch = forModel.slice(i, i + DEFAULTS.batch_size);
    progress.textContent = `On-device model: ${i}/${forModel.length} posts…`;
    try {
      const res = await callEngine<EvalResult>({ op: 'evalBatch', posts: batch, rules });
      batchMs.push(res.ms);
      for (const v of res.verdicts) verdicts.set(v.postId, v);
    } catch (e) {
      // Keyword-only mode: undecided posts are shown, exactly as in the real feed.
      modelNote = `Model stage skipped: ${e instanceof Error ? e.message : e}`;
      for (const p of forModel.slice(i)) verdicts.set(p.id, { hide: false });
      break;
    }
  }
  progress.textContent = modelNote;

  let correct = 0;
  for (const p of set) {
    const shouldHide = Object.values(p.labels).some(Boolean);
    if ((verdicts.get(p.id)?.hide ?? false) === shouldHide) correct++;
  }
  const rows = rules.map((rule) => {
    let tp = 0, fp = 0, fn = 0;
    for (const p of set) {
      const v = verdicts.get(p.id);
      const predicted = !!v?.hide && v.ruleId === rule.id;
      const actual = p.labels[rule.id] === true;
      if (predicted && actual) tp++;
      else if (predicted) fp++;
      else if (actual) fn++;
    }
    return h('tr', {}, h('td', {}, rule.text), h('td', {}, rule.type), h('td', {}, pct(tp, tp + fp)), h('td', {}, pct(tp, tp + fn)));
  });
  const meanMs = batchMs.length ? Math.round(batchMs.reduce((a, b) => a + b, 0) / batchMs.length) : null;

  $('out').replaceChildren(
    h(
      'div',
      { class: 'card' },
      h('p', {}, h('b', {}, `Overall accuracy (hide vs show): ${pct(correct, set.length)}`), ` on ${set.length} posts — target ≥ 85%`),
      h('p', {}, `Decided by keyword prefilter: ${pct(byKeyword, set.length)} · by on-device model: ${pct(set.length - byKeyword, set.length)}`),
      h('p', {}, meanMs === null ? 'No model batches ran.' : `Mean ${meanMs} ms per batch of ${DEFAULTS.batch_size} (${batchMs.length} batches)`),
    ),
    h('div', { class: 'card' }, h('table', {}, h('tr', {}, h('th', {}, 'Rule'), h('th', {}, 'Type'), h('th', {}, 'Precision'), h('th', {}, 'Recall')), ...rows)),
  );
}

$<HTMLButtonElement>('run').onclick = async (e) => {
  const button = e.currentTarget as HTMLButtonElement;
  button.disabled = true;
  await run().catch((err) => ($('progress').textContent = String(err)));
  button.disabled = false;
};
