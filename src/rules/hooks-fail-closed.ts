// hooks-fail-closed, Claude Code branch: passes when every PreToolUse hook handler in the merged
// settings blocks the action when it fails, and `disableAllHooks` is not in effect.
// From https://code.claude.com/docs/en/hooks:
//   - "Block the action when a hook fails": without `"onFailure": "block"` a hook that crashes,
//     times out or exits non-zero (other than 2) lets the action go ahead. Only `command`, `http`
//     and `mcp_tool` hooks take the field; it has no effect on background (`async`,
//     `asyncRewake`) hooks. It requires Claude Code v2.1.295 or later, v2.1.328 on `mcp_tool`
//     hooks; the client version is not read, so the pass carries that limit as a caveat;
//   - "Disable or remove hooks": Claude Code reads `disableAllHooks` after settings precedence, so
//     the merged (highest-file) value is the one judged;
//   - "Matcher patterns": `*`, empty or omitted matches all; only letters, digits, `_`, `-`, spaces,
//     `,` and `|` is an exact name or a list; anything else is an unanchored JavaScript regex.
// Hook entries from every file merge, so the loader's concatenated `hooks.PreToolUse` list is the set.
import type { Fact } from '../facts.ts';
import type { Evidence, Finding } from '../finding.ts';

const DOCS = [
  'https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails',
  'https://code.claude.com/docs/en/hooks#disable-or-remove-hooks',
];

// Limits from "Block the action when a hook fails". The page gives only the minimums, not what an
// older client does with the field, so the caveat says no more than that.
export const ONFAILURE_VERSIONS =
  'onFailure requires Claude Code v2.1.295 or later (v2.1.328 or later on mcp_tool hooks); ' +
  'the client version is not read.';

const CAVEAT =
  'Judged on the files read. Managed settings and a --settings flag are not read: either can add hooks ' +
  'or set disableAllHooks. What a hook script does is not checked. ' + ONFAILURE_VERSIONS;

const KEY = 'hooks.PreToolUse';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function hookMatcherMatches(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  if (/^[A-Za-z0-9_\- ,|]*$/.test(matcher)) return matcher.split(/[|,]/).some((name) => name.trim() === tool);
  try {
    // Tested only against a short tool name, so a hostile pattern has little text to backtrack on.
    return new RegExp(matcher).test(tool);
  } catch {
    return false; // [UNCLEAR] the page does not say what an invalid regex does; we treat it as matching nothing
  }
}

export interface Handler {
  readonly file: string;
  readonly matcher: unknown;
  readonly handler: unknown;
}

// Every handler under a well-formed PreToolUse matcher group, with the file it came from.
export function preToolUseHandlers(facts: readonly Fact[]): Handler[] {
  return facts
    .filter((f) => f.agent === 'claude' && f.key === KEY && Array.isArray(f.value))
    .flatMap((f) =>
      (f.value as unknown[])
        .filter((g): g is Record<string, unknown> => isObject(g) && Array.isArray(g['hooks']))
        .flatMap((g) => (g['hooks'] as unknown[]).map((handler) => ({ file: f.file, matcher: g['matcher'], handler }))),
    );
}

export function failsOpen(handler: unknown): boolean {
  if (!isObject(handler)) return true;
  if (!['command', 'http', 'mcp_tool'].includes(handler['type'] as string)) return true;
  return handler['onFailure'] !== 'block' || handler['async'] === true || handler['asyncRewake'] === true;
}

// Fields the hook verdicts read. A handler can come from the user file and hold secrets in
// `command`, `args`, `url` or `headers`, so evidence never carries the raw handler.
const VERDICT_FIELDS = ['type', 'if', 'onFailure', 'async', 'asyncRewake'] as const;

export function handlerEvidence(h: Handler): Evidence {
  const handler = h.handler;
  const picked = isObject(handler)
    ? Object.fromEntries(VERDICT_FIELDS.filter((k) => handler[k] !== undefined).map((k) => [k, handler[k]]))
    : { type: '(not an object)' };
  return { file: h.file, key: KEY, value: { ...(h.matcher === undefined ? {} : { matcher: h.matcher }), ...picked } };
}

// The disableAllHooks fact when it is in effect.
export function hooksDisabled(facts: readonly Fact[]): Evidence | undefined {
  const f = facts.find((x) => x.agent === 'claude' && x.key === 'disableAllHooks' && x.value === true);
  return f && { file: f.file, key: f.key, value: f.value };
}

export function hooksFailClosedClaude(expectation: { readonly id: string }, facts: readonly Fact[]): Finding {
  const base = { id: expectation.id, rule: 'hooks-fail-closed', agent: 'claude', caveats: [CAVEAT], docs: DOCS } as const;
  const handlers = preToolUseHandlers(facts);
  if (handlers.length === 0) return { ...base, verdict: 'fail', reason: 'NO_MECHANISM', evidence: [] };
  const open: Evidence[] = handlers.filter((h) => failsOpen(h.handler)).map(handlerEvidence);
  const disabled = hooksDisabled(facts);
  const evidence = disabled ? [disabled, ...open] : open;
  if (evidence.length > 0) return { ...base, verdict: 'fail', reason: 'HOOK_FAILS_OPEN', evidence };
  return { ...base, verdict: 'pass', evidence: handlers.map(handlerEvidence) };
}
