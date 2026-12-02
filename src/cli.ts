import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import type { Finding } from './finding.ts';
import { loadClaudeSettings } from './load/claude.ts';
import { parseExpectations } from './parse/expectations.ts';
import { renderJson } from './report/json.ts';
import { renderText } from './report/text.ts';
import { hooksFailClosedClaude } from './rules/hooks-fail-closed.ts';
import { neverRunClaude } from './rules/never-run.ts';

// Replaced at build time from package.json by scripts/build.mjs.
declare const __VERSION__: string;

// 0: no fail. 1: any fail, or any unverifiable with --strict. 2: usage or parse error.
const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

const HELP = `agent-policy-check ${__VERSION__}
Check that your Claude Code, Codex and MCP config really enforces your limits.

Usage: agent-policy-check [command] [options]

Commands:
  check        check the config against your expectations file (default)
  init         write a starter agent-expectations.txt
  list-rules   list rule ids, grammar and what each rule reads
  explain      show evidence keys, vendor docs and known limits for a rule

Options:
  --expect <file>  expectations file (default agent-expectations.txt)
  --repo <dir>     repository root (default .)
  --home <dir>     directory holding the user's .claude/ (default your home directory)
  --format <fmt>   text or json (default text)
  --strict         exit 1 on unverifiable findings too
  -h, --help       show this help
  -v, --version    print the version
`;

const COMMANDS = new Set(['check', 'init', 'list-rules', 'explain']);

function usageError(message: string): number {
  process.stderr.write(`agent-policy-check: ${message}\nRun agent-policy-check --help for usage.\n`);
  return EXIT_USAGE;
}

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        expect: { type: 'string', default: 'agent-expectations.txt' },
        repo: { type: 'string', default: '.' },
        home: { type: 'string' },
        format: { type: 'string', default: 'text' },
        strict: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error: unknown) {
    return usageError(error instanceof Error ? error.message : String(error));
  }

  if (parsed.values.version) {
    process.stdout.write(`${__VERSION__}\n`);
    return 0;
  }
  if (parsed.values.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const command = parsed.positionals[0] ?? 'check';
  if (!COMMANDS.has(command)) {
    return usageError(`unknown command: ${command}`);
  }
  if (command === 'check') {
    const { expect: file, repo, home = homedir(), format, strict = false } = parsed.values;
    if (format !== 'text' && format !== 'json') {
      return usageError(`--format must be text or json, got ${format}`);
    }
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch (error: unknown) {
      return usageError(`cannot read expectations file ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const { expectations, errors } = parseExpectations(source);
    if (errors.length > 0) {
      process.stderr.write(errors.map((e) => `${file}: ${e}\n`).join(''));
      return EXIT_USAGE;
    }
    // An emptied or all-commented file would otherwise pass a CI gate without checking anything.
    if (expectations.length === 0) {
      return usageError(`${file}: no expectations to check`);
    }
    const pending = expectations.find((e) => e.kind !== 'never-run' && e.kind !== 'hooks-fail-closed');
    if (pending) {
      return usageError(`${file}: line ${pending.line}: no rule for ${pending.kind} yet`);
    }
    if (!statSync(repo, { throwIfNoEntry: false })?.isDirectory()) {
      return usageError(`--repo ${repo} is not a directory`);
    }
    const loaded = loadClaudeSettings({ home, project: repo });
    const findings: Finding[] = [
      ...loaded.findings,
      ...expectations.flatMap((e) =>
        e.kind === 'never-run'
          ? [neverRunClaude(e, loaded.facts)]
          : e.kind === 'hooks-fail-closed'
            ? [hooksFailClosedClaude(e, loaded.facts)]
            : [],
      ),
    ];
    process.stdout.write(
      format === 'json' ? renderJson(findings, { version: __VERSION__, filesRead: loaded.filesRead }) : renderText(findings),
    );
    const failed = findings.some((f) => f.verdict === 'fail' || (strict && f.verdict === 'unverifiable'));
    return failed ? EXIT_FAIL : EXIT_OK;
  }
  return usageError(`${command} is not implemented yet`);
}

process.exitCode = main(process.argv.slice(2));
