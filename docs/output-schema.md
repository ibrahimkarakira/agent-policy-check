# Output schema and exit codes

`agent-policy-check check --format json` prints one JSON document. Its JSON Schema (draft 2020-12) is
[`schema/output.schema.json`](../schema/output.schema.json); `test/report-json.test.ts` validates the
reporter's output against it. Fields may be added in later versions; none is renamed or removed.

```json
{
  "tool": "agent-policy-check",
  "version": "0.0.1",
  "filesRead": [".claude/settings.json"],
  "summary": { "pass": 0, "fail": 1, "unverifiable": 0 },
  "findings": [
    {
      "id": "no-rm",
      "rule": "never-run",
      "agent": "claude",
      "verdict": "fail",
      "reason": "NO_MECHANISM",
      "evidence": [],
      "caveats": ["Judged at form level. ..."],
      "docs": ["https://code.claude.com/docs/en/permissions#wildcard-patterns"]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `tool`, `version` | Always `agent-policy-check`, and the version that wrote the report. |
| `filesRead` | Settings files whose text was read, as shown to the user (`~/.claude/settings.json` for the user file). A file that failed to parse is listed and also has a `SETTINGS_PARSE_ERROR` finding. |
| `summary` | Number of findings per verdict. |
| `findings[].id` | Expectation id from the expectations file (`[no-rm]`, or `E01` when none was given). Loader findings use `settings-file`. |
| `findings[].rule` | Rule that judged it, for example `never-run`, or `load-claude` for a settings file problem. |
| `findings[].verdict` | `pass` (a configured mechanism enforces the expectation), `fail` (no mechanism, or one too weak to enforce it) or `unverifiable` (the config alone cannot show whether it is enforced). |
| `findings[].reason` | Stable reason code, absent on most passes. Codes are never renamed; new ones may appear. |
| `findings[].evidence[]` | `file`, `key` (dotted path) and `value` as parsed. `value` is omitted when the key is absent: `null` is a real value a file can hold. |
| `caveats`, `docs` | Known limits of the verdict and the vendor pages it relies on. |

Strings come from config files someone else may have written. Control characters are escaped by JSON
itself; DEL, C1 and Unicode bidi formatting characters are also written as `\uXXXX`, so printing the
report cannot reorder a terminal line. Parsing the JSON gives back the original value.

## Exit codes

Set with `process.exitCode`, so output is never cut short
(https://nodejs.org/api/process.html#processexitcode).

| Code | When |
|---|---|
| 0 | No finding is `fail`. `unverifiable` findings do not fail the run unless `--strict` is given. |
| 1 | At least one `fail`, or with `--strict` at least one `unverifiable`. |
| 2 | Usage or parse error: unknown option or command, `--format` other than `text` or `json`, an expectations file that is missing, has an invalid line, or holds no expectations (empty, or only comments and blank lines), or an expectation whose rule is not implemented yet. Nothing is printed on stdout. |

```sh
agent-policy-check check --format json > report.json; echo $?
agent-policy-check check --strict; echo $?
```
