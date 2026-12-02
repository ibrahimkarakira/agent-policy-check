import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('--version prints the package version and exits 0', () => {
  const r = run('--version');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), pkg.version);
  assert.equal(r.stdout.trim(), '0.0.1');
});

test('--help lists every command and exits 0', () => {
  const r = run('--help');
  assert.equal(r.status, 0, r.stderr);
  for (const cmd of ['check', 'init', 'list-rules', 'explain']) {
    assert.match(r.stdout, new RegExp(`^\\s+${cmd}\\b`, 'm'), `help is missing ${cmd}`);
  }
});

test('an unknown option is a usage error: exit 2, message on stderr', () => {
  const r = run('--no-such-flag');
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /no-such-flag/);
});

test('an unknown command is a usage error: exit 2', () => {
  const r = run('frobnicate');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command: frobnicate/);
});

// check: corpus cases and a temp repo; --home points inside the case so the real home is never read.
const corpus = fileURLToPath(new URL('../corpus/', import.meta.url));

function check(dir: string, ...args: string[]) {
  return run('check', '--repo', dir, '--home', join(dir, 'home'), '--expect', join(dir, 'expectations.txt'), ...args);
}

test('check --format json on a corpus bad case: exit 1, JSON with summary', () => {
  const r = check(join(corpus, 'bad', 'no-rules'), '--format', 'json');
  assert.equal(r.status, 1, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual(doc.summary, { pass: 0, fail: 1, unverifiable: 0 });
  assert.deepEqual(doc.filesRead, ['.claude/settings.json']);
  assert.equal(doc.findings[0].reason, 'NO_MECHANISM');
});

test('check on a corpus good case: exit 0, text summary by default', () => {
  const r = check(join(corpus, 'good', 'deny-exact-form'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^PASS\s+claude\s+no-rm \(never-run\)$/m);
  assert.match(r.stdout, /^summary: 1 pass, 0 fail, 0 unverifiable$/m);
});

test('check judges hooks fail closed: block passes, disableAllHooks in the local file fails', () => {
  assert.equal(check(join(corpus, 'good', 'hooks-block')).status, 0);
  const r = check(join(corpus, 'bad', 'hooks-disabled-local'), '--format', 'json');
  assert.equal(r.status, 1, r.stderr);
  assert.equal(JSON.parse(r.stdout).findings[0].reason, 'HOOK_FAILS_OPEN');
});

test('--strict turns an unverifiable-only result from exit 0 to exit 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apc-strict-'));
  try {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude', 'settings.json'), '{ "permissions": { "deny": ["Bash(rm -rf *)"] } }');
    // A repo-file bypassPermissions is skipped by current Claude Code but honoured by older versions.
    writeFileSync(join(dir, '.claude', 'settings.local.json'), '{ "permissions": { "defaultMode": "bypassPermissions" } }');
    writeFileSync(join(dir, 'expectations.txt'), '[no-rm] never run rm -rf\n');
    const plain = check(dir, '--format', 'json');
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(JSON.parse(plain.stdout).summary, { pass: 1, fail: 0, unverifiable: 1 });
    assert.equal(check(dir, '--format', 'json', '--strict').status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing expectations file is exit 2', () => {
  const r = run('check', '--expect', join(corpus, 'no-such-file.txt'));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /cannot read expectations file/);
});

test('an expectations file with only comments is exit 2, not a silent pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apc-empty-'));
  try {
    writeFileSync(join(dir, 'expectations.txt'), '# nothing\n\n');
    const r = check(dir, '--strict');
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /no expectations to check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a --repo that does not exist is exit 2 with empty stdout', () => {
  const r = run(
    'check',
    '--repo', join(corpus, 'no-such-repo'),
    '--home', join(corpus, 'no-such-home'),
    '--expect', join(corpus, 'good', 'deny-exact-form', 'expectations.txt'),
  );
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /--repo .* is not a directory/);
});

test('an unknown --format is exit 2', () => {
  const r = check(join(corpus, 'good', 'deny-exact-form'), '--format', 'xml');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--format must be text or json/);
});
