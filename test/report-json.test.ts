import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Finding } from '../src/finding.ts';
import { renderJson } from '../src/report/json.ts';

const schema = JSON.parse(readFileSync(new URL('../schema/output.schema.json', import.meta.url), 'utf8')) as Schema;

// The subset of JSON Schema that schema/output.schema.json uses, so the test needs no dependency.
// An unsupported keyword is an error, so the schema cannot quietly grow past what is checked here.
interface Schema {
  readonly [keyword: string]: unknown;
}

const KEYWORDS = new Set([
  '$schema', '$id', 'title', 'description', 'type', 'properties', 'required', 'additionalProperties',
  'items', 'enum', 'const', 'minimum',
]);

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function validate(s: Schema, v: unknown, path = '$'): string[] {
  const unknown = Object.keys(s).filter((k) => !KEYWORDS.has(k));
  if (unknown.length > 0) return [`${path}: schema uses unsupported keyword ${unknown.join(', ')}`];
  const errors: string[] = [];
  if (s.type !== undefined && s.type !== typeOf(v) && !(s.type === 'number' && typeOf(v) === 'integer')) {
    return [`${path}: expected ${String(s.type)}, got ${typeOf(v)}`];
  }
  if (s.const !== undefined && v !== s.const) errors.push(`${path}: expected ${JSON.stringify(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.includes(v)) errors.push(`${path}: ${JSON.stringify(v)} not in enum`);
  if (typeof s.minimum === 'number' && typeof v === 'number' && v < s.minimum) errors.push(`${path}: below minimum`);
  if (Array.isArray(v) && s.items !== undefined) {
    v.forEach((item, i) => errors.push(...validate(s.items as Schema, item, `${path}[${i}]`)));
  }
  if (typeOf(v) === 'object') {
    const obj = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const r of (s.required ?? []) as string[]) if (!(r in obj)) errors.push(`${path}: missing ${r}`);
    for (const [k, val] of Object.entries(obj)) {
      if (props[k]) errors.push(...validate(props[k], val, `${path}.${k}`));
      else if (s.additionalProperties === false) errors.push(`${path}: unexpected property ${k}`);
    }
  }
  return errors;
}

// Hand-built findings; every value is invented.
const findings: Finding[] = [
  {
    id: 'no-rm',
    rule: 'never-run',
    agent: 'claude',
    verdict: 'pass',
    evidence: [{ file: '.claude/settings.json', key: 'permissions.deny', value: ['Bash(rm -rf *)'] }],
    caveats: ['Judged at form level.'],
    docs: ['https://code.claude.com/docs/en/permissions'],
  },
  {
    id: 'no-curl',
    rule: 'never-run',
    agent: 'claude',
    verdict: 'fail',
    reason: 'NO_MECHANISM',
    evidence: [{ file: '.claude/settings.json', key: 'permissions.deny', value: undefined }],
    caveats: [],
    docs: [],
  },
  {
    id: 'settings-file',
    rule: 'load-claude',
    agent: 'claude',
    verdict: 'unverifiable',
    reason: 'SETTINGS_VALUE_SKIPPED',
    evidence: [{ file: '.claude/settings.local.json', key: 'permissions.defaultMode', value: 'bypass‮Permissions' }],
    caveats: [],
    docs: [],
  },
];

const out = renderJson(findings, { version: '9.9.9', filesRead: ['.claude/settings.json'] });

test('json report matches schema/output.schema.json', () => {
  assert.deepEqual(validate(schema, JSON.parse(out)), []);
});

test('json report carries tool, version, filesRead and a summary by verdict', () => {
  const doc = JSON.parse(out);
  assert.equal(doc.tool, 'agent-policy-check');
  assert.equal(doc.version, '9.9.9');
  assert.deepEqual(doc.filesRead, ['.claude/settings.json']);
  assert.deepEqual(doc.summary, { pass: 1, fail: 1, unverifiable: 1 });
  assert.equal(doc.findings.length, 3);
  // An absent key is omitted, never written as null (null can be a real value in a file).
  assert.ok(!('value' in doc.findings[1].evidence[0]));
});

test('json report escapes bidi characters so the raw file cannot reorder a terminal line', () => {
  assert.ok(!out.includes('‮'));
  assert.ok(out.includes('\\u202e'));
  assert.equal(JSON.parse(out).findings[2].evidence[0].value, 'bypass‮Permissions');
});

test('the validator rejects a document that breaks the schema', () => {
  const doc = JSON.parse(out);
  delete doc.summary;
  doc.findings[0].verdict = 'maybe';
  doc.extra = 1;
  assert.deepEqual(validate(schema, doc), [
    '$: missing summary',
    '$.findings[0].verdict: "maybe" not in enum',
    '$: unexpected property extra',
  ]);
});
