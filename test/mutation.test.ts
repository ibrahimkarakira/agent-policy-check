// Mutation test over corpus/good: proves each rule reads what it cites. For every leaf (scalar
// key or array element) in a case's settings files that a passing finding cites as evidence, a
// copy of the case is made with that leaf deleted (booleans flipped instead) and judged again.
// The finding must then be `fail` or `unverifiable`; a mutation that leaves it `pass` survives,
// and the test fails unless test/mutation-exceptions.json lists it with a reason.
// Several good cases carry a second deny rule that does not cover the command (`Bash(curl *)`, `Bash(git push:*)`):
// deleting the covering rule then leaves a non-empty deny list, so a matcher that ignores the
// command keeps `pass` and is caught here, not only by the bad cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Evidence } from '../src/finding.ts';
import { handlerEvidence, preToolUseHandlers } from '../src/rules/hooks-fail-closed.ts';
import { judgeCase } from './corpus-judge.ts';

const good = join(import.meta.dirname, '..', 'corpus', 'good');

// Settings files a case can hold, keyed by the name findings cite them under.
const FILES: Record<string, string> = {
  '.claude/settings.json': '.claude/settings.json',
  '.claude/settings.local.json': '.claude/settings.local.json',
  '~/.claude/settings.json': 'home/.claude/settings.json',
};

interface Exception {
  readonly case: string;
  readonly file: string;
  readonly key: string;
  readonly value: unknown;
  readonly reason: string;
}

const exceptions = JSON.parse(
  readFileSync(join(import.meta.dirname, 'mutation-exceptions.json'), 'utf8'),
) as Exception[];

interface Mutation {
  readonly file: string; // as cited, for example `.claude/settings.json`
  readonly key: string; // dotted path, as in Fact.key
  readonly value: unknown; // the leaf removed or flipped
  readonly apply: (settings: unknown) => unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// Every leaf of a settings object, each with a function that returns a mutated copy.
// ponytail: keys joined with '.', which matches Fact.key for the plain key names the corpus uses;
// a key holding '.' or '[' would need the loader's keyOf quoting.
function mutations(file: string, value: unknown, key = '', edit = (f: (v: unknown) => unknown) => f): Mutation[] {
  if (isObject(value)) {
    return Object.entries(value).flatMap(([k, v]) =>
      mutations(file, v, key ? `${key}.${k}` : k, (f) =>
        edit((o) => {
          const copy = { ...(o as Record<string, unknown>) };
          const next = f(copy[k]);
          if (next === undefined) delete copy[k];
          else copy[k] = next;
          return copy;
        }),
      ),
    );
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => ({
      file,
      key,
      value: v,
      apply: edit((a) => (a as unknown[]).filter((_, j) => j !== i)),
    }));
  }
  return [{ file, key, value, apply: edit(() => (typeof value === 'boolean' ? !value : undefined)) }];
}

// Hook evidence is trimmed (no command, args, url or headers), so a PreToolUse group leaf counts
// as cited when the evidence equals one of its handlers trimmed the same way.
const hookEvidence = (m: Mutation): unknown[] =>
  preToolUseHandlers([{ agent: 'claude', key: m.key, value: [m.value], file: m.file, scope: 'project' }]).map(
    (h) => handlerEvidence(h).value,
  );

const cites = (evidence: readonly Evidence[], m: Mutation) =>
  evidence.some(
    (e) =>
      e.file === m.file &&
      e.key === m.key &&
      (isDeepStrictEqual(e.value, m.value) ||
        (Array.isArray(e.value) && e.value.some((v) => isDeepStrictEqual(v, m.value))) ||
        hookEvidence(m).some((v) => isDeepStrictEqual(v, e.value))),
  );

function readFiles(dir: string): [shown: string, settings: unknown][] {
  return Object.entries(FILES).flatMap(([shown, rel]): [string, unknown][] => {
    try {
      return [[shown, JSON.parse(readFileSync(join(dir, rel), 'utf8'))]];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  });
}

let total = 0;
let killed = 0;
const exempted = new Set<Exception>();

for (const name of readdirSync(good)) {
  const caseName = `good/${name}`;
  test(`mutation ${caseName}`, () => {
    const dir = join(good, name);
    const passing = judgeCase(dir).filter((f) => f.verdict === 'pass');
    assert.ok(passing.length > 0, `${caseName} has no passing finding`);
    const targets = readFiles(dir).flatMap(([shown, settings]) =>
      mutations(shown, settings)
        .filter((m) => passing.some((f) => cites(f.evidence, m)))
        .map((m) => ({ m, settings })),
    );
    assert.ok(targets.length > 0, `${caseName}: no evidence leaf found in its settings files`);
    for (const { m, settings } of targets) {
      total++;
      const tmp = mkdtempSync(join(tmpdir(), 'apc-mutation-'));
      try {
        cpSync(dir, tmp, { recursive: true });
        writeFileSync(join(tmp, FILES[m.file] as string), JSON.stringify(m.apply(settings)));
        const after = judgeCase(tmp);
        const survived = passing.filter(
          (f) => cites(f.evidence, m) && after.find((a) => a.id === f.id)?.verdict === 'pass',
        );
        if (survived.length === 0) {
          killed++;
          continue;
        }
        const ex = exceptions.find(
          (x) => x.case === caseName && x.file === m.file && x.key === m.key && isDeepStrictEqual(x.value, m.value),
        );
        assert.ok(
          ex,
          `${caseName}: removing ${m.file} ${m.key} ${JSON.stringify(m.value)} left ` +
            `${survived.map((f) => f.id).join(', ')} passing`,
        );
        exempted.add(ex);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });
}

test('mutation exceptions each carry a reason', () => {
  for (const x of exceptions) assert.ok(typeof x.reason === 'string' && x.reason.trim() !== '', JSON.stringify(x));
});

test('mutation summary', () => {
  process.stdout.write(`mutations: ${total} killed: ${killed} exempt: ${exempted.size}\n`);
  assert.ok(total > 0);
  assert.equal(killed + exempted.size, total);
  // A stale exception would hide a future survivor of the same leaf; drop it when it stops applying.
  assert.equal(exempted.size, exceptions.length, 'every exception must match a surviving mutation');
});
