# Certify Sync

Update `.certify/config.json` when test suites, source paths, or test/coverage commands have changed, while preserving existing waivers and explicit exclusions.

Use `init` for day-1 setup, `sync` to align config with repository changes, and `doctor` to diagnose broken globs, stale commands, or orphaned ledger items.

## Step 1: Compare current repo state against `.certify/config.json`

```bash
<skill-dir>/scripts/certify discover --json
<skill-dir>/scripts/certify doctor --json
```

Identify:
- New test suites, packages, or languages not yet mapped in `suites`.
- Moved or renamed test/source directories causing dead globs.
- Updated test or coverage commands in `Makefile`, CI, or manifests.

## Step 2: Confirm proposed updates

Show the exact additions/updates to `.certify/config.json` and confirm that existing `waivers` and `ignore_paths` remain intact. Wait for user confirmation if suites or commands are changing materially.

## Step 3: Apply and verify

Update `.certify/config.json` cleanly, then verify:

```bash
<skill-dir>/scripts/certify doctor
<skill-dir>/scripts/certify footprint
```

Report the updated suite count, footprint summary, and any remaining doctor notes.
