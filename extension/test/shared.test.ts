// Run: npm test   (Node runs TypeScript directly).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { prefilter } from '../src/shared/prefilter.ts';
import { parseCompiled, render } from '../src/shared/prompts.ts';
import type { Post, Rule } from '../src/shared/types.ts';

const vectors = JSON.parse(readFileSync(new URL('../../shared/testvectors.json', import.meta.url), 'utf8')) as {
  rules: Rule[];
  cases: { name: string; rules: string[]; post: Partial<Post>; expect: object }[];
};

for (const c of vectors.cases) {
  test(`prefilter: ${c.name}`, () => {
    const rules = c.rules.map((id) => vectors.rules.find((r) => r.id === id)!);
    const post: Post = { id: 'p', site: 'x', author: '', text: '', ...c.post };
    assert.deepEqual(prefilter(post, rules), c.expect);
  });
}

test('render: sections, first2 filter, and no re-scan of inserted text', () => {
  const out = render('{{#posts}}<{{id}}:{{text}}>{{/posts}} {{ex|first2}} {{who}}', {
    who: 'me',
    ex: ['a', 'b', 'c'],
    posts: [{ id: '1', text: '{{who}}' }],
  });
  assert.equal(out, '<1:{{who}}> "a" | "b" me');
});

test('parseCompiled: tolerates code fences, normalises and caps', () => {
  const { compiled, type } = parseCompiled(
    '```json\n{"type":"spoiler","keywords":["Luffy "," ",5],"entities":["Elbaf"],"hideExamples":["a"],"showExamples":[],"summary":" s "}\n```',
  );
  assert.equal(type, 'spoiler');
  assert.deepEqual(compiled.keywords, ['luffy']);
  assert.equal(compiled.summary, 's');
  assert.throws(() => parseCompiled('sorry, no'));
});

test('parseCompiled: generic words never hide posts on their own', () => {
  const { compiled } = parseCompiled(
    '{"summary":"s","keywords":["avengers doomsday","leak","post credits","Ending"],"entities":["Doctor Doom","Cameo"],"contextWords":["doomsday"]}',
  );
  assert.deepEqual(compiled.keywords, ['avengers doomsday']);
  assert.deepEqual(compiled.entities, ['Doctor Doom']);
  assert.deepEqual(compiled.contextWords, ['doomsday', 'leak', 'post credits', 'ending', 'cameo']);
});

test('parseCompiled: returns suggested source pages separately from the rule', () => {
  const { compiled, sources } = parseCompiled('{"summary":"s","sources":["https://onepiece.fandom.com/wiki/Chapter_1160",3]}');
  assert.deepEqual(sources, ['https://onepiece.fandom.com/wiki/Chapter_1160']);
  assert.equal('sources' in compiled, false);
  assert.deepEqual(parseCompiled('{"summary":"s"}').sources, []);
});

test('Remote Config template matches the bundled defaults', async () => {
  const { DEFAULTS } = await import('../src/shared/config.ts');
  const tpl = JSON.parse(readFileSync(new URL('../../firebase/remoteconfig.template.json', import.meta.url), 'utf8')) as {
    parameters: Record<string, { defaultValue: { value: string } }>;
  };
  for (const [key, def] of Object.entries(DEFAULTS)) {
    const value = tpl.parameters[key]?.defaultValue.value;
    assert.ok(value !== undefined, `${key} missing from template`);
    if (key === 'site_selectors') assert.deepEqual(JSON.parse(value), JSON.parse(String(def)), key);
    else assert.equal(value, String(def), key);
  }
});
