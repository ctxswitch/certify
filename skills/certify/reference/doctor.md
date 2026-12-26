# Certify Doctor

Diagnose and repair hygiene issues in `.certify/config.json`, `.certify/ledger.json`, and leftover `.cache/certify/` run directories. Does not edit tests or production code.

## Step 1: Run deterministic diagnostics

```bash
<skill-dir>/scripts/certify doctor --json
<skill-dir>/scripts/certify ledger list --status open --json
```

## Step 2: Inspect reported issues

Review each issue reported by `certify doctor`:
- `missing_config` → recommend `/certify init`.
- `missing_test_command` / `missing_coverage_command` → check repo manifests/CI and offer to configure them via `/certify sync`.
- `dead_glob` → identify whether the directory moved (fix via `/certify sync`) or was deleted (remove dead glob).
- `unused_waiver` / `waiver_missing_reason` → ask whether to prune expired waivers or document missing reasons.
- `orphaned_finding` / `stale_finding` → verify whether deleted/changed files resolved the open ledger entry and offer to update `.certify/ledger.json`.
- `leftover_run_cache` → inspect `.cache/certify/<session>/run.md` and ask whether to resume the interrupted run or clean up the stale directory.

## Step 3: Repair confirmed items and re-verify

Apply only user-confirmed repairs to `.certify/` or `.cache/certify/`, then re-run `<skill-dir>/scripts/certify doctor` to confirm healthy status.
