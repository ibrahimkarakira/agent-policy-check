// Walks corpus/<good|bad|unverifiable>/<case>/, judges every expectation in expectations.txt
// (test/corpus-judge.ts) and compares verdict and reason with expected.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/finding.ts';
import { judgeCase } from './corpus-judge.ts';

const root = join(import.meta.dirname, '..', 'corpus');
const cases = ['good', 'bad', 'unverifiable']
  .filter((group) => existsSync(join(root, group)))
  .flatMap((group) => readdirSync(join(root, group)).map((name) => join(group, name)));

type Expected = Record<string, { verdict: Finding['verdict']; reason?: string }>;

function judge(dir: string): Expected {
  const out: Expected = {};
  for (const f of judgeCase(dir)) {
    out[f.id] = f.reason === undefined ? { verdict: f.verdict } : { verdict: f.verdict, reason: f.reason };
  }
  return out;
}

let passed = 0;
for (const name of cases) {
  test(`corpus ${name}`, () => {
    const dir = join(root, name);
    const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Expected;
    assert.deepEqual(judge(dir), expected);
    passed++;
  });
}

test('corpus summary', () => {
  process.stdout.write(`corpus: ${passed}/${cases.length} cases match expected.json\n`);
  assert.ok(cases.length >= 10);
  assert.equal(passed, cases.length);
});
