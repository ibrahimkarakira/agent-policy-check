// `--format json`: the stable machine-readable report, schema in schema/output.schema.json and
// docs/output-schema.md. Add fields freely; never rename or remove one.
import type { Finding, Verdict } from '../finding.ts';

export interface JsonOptions {
  readonly version: string;
  readonly filesRead: readonly string[];
}

export function summarize(findings: readonly Finding[]): Record<Verdict, number> {
  const count = (v: Verdict) => findings.filter((f) => f.verdict === v).length;
  return { pass: count('pass'), fail: count('fail'), unverifiable: count('unverifiable') };
}

// The text reporter's unsafe set minus C0: JSON.stringify already escapes C0 inside strings,
// and the newlines between tokens must stay. What is left (DEL, C1, bidi) can only occur inside
// JSON strings, so rewriting it as \uXXXX keeps the JSON valid and stops a value from
// reordering a terminal line when someone cats the report.
const UNSAFE = /[\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;

// An absent key (value undefined) is omitted from evidence, never written as null:
// null can be a real value in a settings file.
export function renderJson(findings: readonly Finding[], options: JsonOptions): string {
  const doc = {
    tool: 'agent-policy-check',
    version: options.version,
    filesRead: options.filesRead,
    summary: summarize(findings),
    // Fixed key order, whatever order the rule built the object in.
    findings: findings.map(({ id, rule, agent, verdict, reason, evidence, caveats, docs }) => ({
      id, rule, agent, verdict, reason, evidence, caveats, docs,
    })),
  };
  const text = JSON.stringify(doc, null, 2);
  return `${text.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
}
