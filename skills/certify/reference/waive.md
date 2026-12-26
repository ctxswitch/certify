# Certify Waive

Record a narrow, user-confirmed exception in `.certify/config.json` and mark any corresponding `.certify/ledger.json` finding as `waived`.

**Hard rule:** Never add a waiver silently or without explicit user confirmation and a concrete reason.

## Step 1: Confirm waiver details with the user

Before editing `.certify/config.json`, confirm:
- **Target finding ID** (`T<n>`, if tracked in `.certify/ledger.json`) or category + file/glob target.
- **Concrete reason:** why keeping the test or leaving the path uncovered is intentional (e.g., regulatory compatibility matrix, defensive panic path unreachable without hardware fault, legacy fixture scheduled for removal in Q3).
- **Optional revisit condition** (release, milestone, or refactor trigger).

## Step 2: Record the waiver

Add a narrow entry to `waivers` in `.certify/config.json`:

```json
{
  "id": "W1",
  "category": "coverage",
  "target": "crates/server/src/platform/fallback.rs",
  "match": "unreachable OS fault path",
  "reason": "Defensive OS-level fault branch intentionally left uncovered.",
  "revisit": "Re-evaluate if platform transport layer is replaced"
}
```

If linked to an open ledger finding:

```bash
<skill-dir>/scripts/certify ledger update <ID> --status waived --note "Waived via W1: <reason>"
```

## Step 3: Verify

Run `<skill-dir>/scripts/certify doctor` to confirm the waiver glob matches real files and `.certify/config.json` remains healthy.
