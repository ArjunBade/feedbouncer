// Run: npm test   (Node runs TypeScript directly). Same vectors as the Kotlin PrefilterTest.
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
