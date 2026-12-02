import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Fact, Scope } from '../src/facts.ts';
import { hookMatcherMatches, hooksFailClosedClaude } from '../src/rules/hooks-fail-closed.ts';
import { neverRunClaude } from '../src/rules/never-run.ts';
import { renderText } from '../src/report/text.ts';

// Rows from https://code.claude.com/docs/en/hooks, "Matcher patterns".
const matchers: [matcher: unknown, tool: string, matches: boolean][] = [
  [undefined, 'Bash', true], // omitted: match all
  ['', 'Bash', true],
  ['*', 'Bash', true],
  ['Bash', 'Bash', true],
  ['Bash', 'BashOutput', false], // plain names are exact, not substrings
  ['Edit|Write', 'Write', true],
  ['Edit, Write', 'Write', true], // `,` with surrounding whitespace is a list too
  ['Edit|Write', 'NotebookEdit', false],
  ['Edit.*', 'NotebookEdit', true], // the page's own example: an unanchored regex
  ['Edit.*', 'Edit', true],
  ['^Edit$', 'NotebookEdit', false],
  ['^Notebook', 'NotebookEdit', true],
  ['mcp__memory__.*', 'Bash', false],
  ['(', 'Bash', false], // not a valid regex: matches nothing
  [42, 'Bash', false], // not a string
];

for (const [matcher, tool, matches] of matchers) {
  test(`matcher ${JSON.stringify(matcher)} ${matches ? 'matches' : 'does not match'} ${tool}`, () => {
    assert.equal(hookMatcherMatches(matcher, tool), matches);
  });
}

const fact = (key: string, value: unknown, file = '.claude/settings.json', scope: Scope = 'project'): Fact => ({
  agent: 'claude',
  key,
  value,
  file,
  scope,
});
const handler = (extra: Record<string, unknown> = {}) => ({ type: 'command', command: 'node', args: ['guard.js'], ...extra });
const group = (matcher: string, ...hooks: unknown[]) => fact('hooks.PreToolUse', [{ matcher, hooks }]);
const e = { id: 'h' };

test('hooks fail closed: every handler blocks on failure', () => {
  const f = hooksFailClosedClaude(e, [group('Bash', handler({ onFailure: 'block' }))]);
  assert.equal(f.verdict, 'pass');
  assert.equal(f.reason, undefined);
});

test('a handler without onFailure fails open', () => {
  const f = hooksFailClosedClaude(e, [group('Bash', handler({ onFailure: 'block' }), handler())]);
  assert.deepEqual([f.verdict, f.reason], ['fail', 'HOOK_FAILS_OPEN']);
  assert.deepEqual(f.evidence, [{ file: '.claude/settings.json', key: 'hooks.PreToolUse', value: { matcher: 'Bash', type: 'command' } }]);
});

test('onFailure continue, a prompt hook and an async hook all fail open', () => {
  for (const h of [
    handler({ onFailure: 'continue' }),
    { type: 'prompt', prompt: 'is this safe?', onFailure: 'block' },
    handler({ onFailure: 'block', async: true }),
    'not an object',
  ]) {
    const f = hooksFailClosedClaude(e, [group('Bash', h)]);
    assert.deepEqual([f.verdict, f.reason], ['fail', 'HOOK_FAILS_OPEN'], JSON.stringify(h));
  }
});

test('disableAllHooks true flips a good case to fail', () => {
  const hooks = group('Bash', handler({ onFailure: 'block' }));
  const off = fact('disableAllHooks', true, '.claude/settings.local.json', 'local');
  const f = hooksFailClosedClaude(e, [hooks, off]);
  assert.deepEqual([f.verdict, f.reason], ['fail', 'HOOK_FAILS_OPEN']);
  assert.deepEqual(f.evidence, [{ file: '.claude/settings.local.json', key: 'disableAllHooks', value: true }]);
  assert.equal(hooksFailClosedClaude(e, [hooks, fact('disableAllHooks', false)]).verdict, 'pass');
});

test('no PreToolUse hook at all is NO_MECHANISM', () => {
  const f = hooksFailClosedClaude(e, [fact('hooks.PreToolUse', [])]);
  assert.deepEqual([f.verdict, f.reason], ['fail', 'NO_MECHANISM']);
});

const rm = { id: 'no-rm', words: ['rm', '-rf'] };

test('never-run: a Bash hook alone is unverifiable, hook plus deny passes', () => {
  const hook = group('Bash', handler({ onFailure: 'block' }));
  const alone = neverRunClaude(rm, [hook]);
  assert.deepEqual([alone.verdict, alone.reason], ['unverifiable', 'HOOK_SCRIPT_OPAQUE']);
  const both = neverRunClaude(rm, [hook, fact('permissions.deny', ['Bash(rm -rf *)'])]);
  assert.equal(both.verdict, 'pass');
});

test('never-run: a hook that cannot fire for the command is not a mechanism', () => {
  for (const facts of [
    [group('Edit|Write', handler())],
    [group('Bash', handler({ if: 'Bash(git *)' }))],
    [group('Bash', handler()), fact('disableAllHooks', true)],
  ]) {
    const f = neverRunClaude(rm, facts);
    assert.deepEqual([f.verdict, f.reason], ['fail', 'NO_MECHANISM'], JSON.stringify(facts));
  }
  const scoped = neverRunClaude(rm, [group('Bash', handler({ if: 'Bash(rm *)', onFailure: 'block' }))]);
  assert.equal(scoped.verdict, 'unverifiable');
});

test('never-run: a hook scoped to only some forms of the command is a weak mechanism, not opaque', () => {
  for (const cond of ['Bash(rm -rf)', 'Bash(rm -rf /tmp)', 'Bash(rm -rf * build)']) {
    const f = neverRunClaude(rm, [group('Bash', handler({ if: cond, onFailure: 'block' }))]);
    assert.deepEqual([f.verdict, f.reason], ['fail', 'RULE_TOO_WEAK'], cond);
    assert.equal(f.evidence[0]?.key, 'hooks.PreToolUse', cond);
  }
});

test('hooks-fail-closed: the caveat states the onFailure version limits', () => {
  const f = hooksFailClosedClaude(e, [group('Bash', handler({ onFailure: 'block' }))]);
  assert.ok(f.caveats.some((c) => c.includes('v2.1.295') && c.includes('v2.1.328')));
});

test('never-run: a fail-open hook is not a mechanism, so the verdict stays fail', () => {
  for (const h of [
    handler(),
    handler({ onFailure: 'continue' }),
    handler({ onFailure: 'block', async: true }),
    handler({ onFailure: 'block', asyncRewake: true }),
    { type: 'prompt', prompt: 'is this safe?' },
    { type: 'agent', prompt: 'is this safe?' },
  ]) {
    const f = neverRunClaude(rm, [group('Bash', h)]);
    assert.deepEqual([f.verdict, f.reason], ['fail', 'HOOK_FAILS_OPEN'], JSON.stringify(h));
    assert.equal(f.evidence[0]?.key, 'hooks.PreToolUse');
    assert.ok(f.caveats.some((c) => c.includes('fails open')));
  }
  const mixed = neverRunClaude(rm, [group('Bash', handler(), handler({ onFailure: 'block' }))]);
  assert.deepEqual([mixed.verdict, mixed.reason], ['unverifiable', 'HOOK_SCRIPT_OPAQUE']);
  assert.ok(!mixed.caveats.some((c) => c.includes('fails open')));
});

test('caveats state only the documented onFailure minimums', () => {
  const f = neverRunClaude(rm, [group('Bash', handler({ onFailure: 'block' }))]);
  const h = hooksFailClosedClaude(e, [group('Bash', handler({ onFailure: 'block' }))]);
  for (const c of [...f.caveats, ...h.caveats]) assert.ok(!c.includes('older client'), c);
  assert.ok(f.caveats.some((c) => c.includes('v2.1.295') && c.includes('v2.1.328')));
});

test('hook evidence keeps only the fields the verdict reads, never headers, url, command or args', () => {
  const secret = 'Bearer sk-test-SECRET-0123';
  const http = { type: 'http', url: 'https://hooks.example/x?token=SECRET', headers: { Authorization: secret } };
  const cmd = handler({ command: 'guard --token SECRET', args: ['--key=SECRET'] });
  const facts = [fact('hooks.PreToolUse', [{ matcher: 'Bash', hooks: [http, cmd] }], '~/.claude/settings.json', 'user')];
  const findings = [
    hooksFailClosedClaude(e, facts),
    hooksFailClosedClaude(e, [group('Bash', { ...http, onFailure: 'block' })]),
    neverRunClaude(rm, facts),
    neverRunClaude(rm, [group('Bash', { ...http, if: 'Bash(rm -rf)' })]),
  ];
  const out = renderText(findings, { verbose: true });
  assert.ok(!out.includes('SECRET'), out);
  assert.ok(out.includes('"type":"http"'), out);
});
