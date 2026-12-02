// Judges one corpus case directory: loads its settings (the directory is the repo root, `home/`
// stands in for the home directory) and runs every expectation in expectations.txt through its
// rule. Shared by test/corpus.test.ts and test/mutation.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/finding.ts';
import { loadClaudeSettings } from '../src/load/claude.ts';
import { parseExpectations } from '../src/parse/expectations.ts';
import { hooksFailClosedClaude } from '../src/rules/hooks-fail-closed.ts';
import { neverRunClaude } from '../src/rules/never-run.ts';

export function judgeCase(dir: string): Finding[] {
  const { expectations, errors } = parseExpectations(readFileSync(join(dir, 'expectations.txt'), 'utf8'));
  assert.deepEqual(errors, []);
  const { facts, findings } = loadClaudeSettings({ home: join(dir, 'home'), project: dir });
  assert.deepEqual(findings, []);
  return expectations.map((e) => {
    if (e.kind === 'never-run') return neverRunClaude(e, facts);
    if (e.kind === 'hooks-fail-closed') return hooksFailClosedClaude(e, facts);
    throw new Error(`no rule for ${e.kind} yet`);
  });
}
