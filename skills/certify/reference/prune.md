# Certify Prune

Delete zero-value tests—exact duplicates, pedantic literal permutations, trivial getters, zero-assertion smoke tests, and dependency-only tests—while proving zero loss of coverage or locally owned behavioral protection.

**Hard boundaries:**
- Never merge valid overlapping cases/fixtures here (use [consolidate.md](consolidate.md)).
- Never upgrade weak assertions here (use [tighten.md](tighten.md)).
- Never add new tests for uncovered paths during `prune`—new coverage masks coverage lost by deletions (use [cover.md](cover.md) separately).
- Never edit production code.

## Step 1: Establish immutable baseline

Read `<skill-dir>/reference/test-anti-patterns.md` and [run-format.md](run-format.md).

1. Confirm the working tree is clean (or record existing edits) and the canonical test suite is **green**. If the suite is red, stop and report the blocker.
2. Capture baseline footprint:
   ```bash
   <skill-dir>/scripts/certify footprint <target> --json
   ```
3. Run the canonical `coverage_command` from `.certify/config.json` and copy the raw coverage artifact to `.cache/certify/<session>/baseline-coverage.<ext>`. If no coverage tool can be measured, stop before deleting tests unless the user explicitly approves a code-inspection-only prune.

## Step 2: Verify every deletion candidate before editing

For every candidate test or parameterized case (from ledger `T<n>` IDs or the target scope), verify:
- **Redundant:** name the exact **surviving test** that protects the same locally owned claim under the same meaningful conditions with assertions at least as strong.
- **Pedantic:** prove it varies a literal or inspects an incidental detail without hitting a different rule, branch, risk class, or externally visible outcome.
- **Dependency behavior:** prove it tests only the language, framework, or external library contract with zero local configuration, translation, or error policy.
- **Unsettled:** if the distinct claim cannot be established with confidence, keep the test—never delete an unsettled test.

If zero tests qualify under these rules, make zero edits and report a clean suite.

## Step 3: Prune in small behavior-level batches

Delete tests in small batches grouped by behavior. Clean up now-unused test-only helpers if no remaining test uses them.

After **each** batch:
1. Run focused tests, then run the canonical `coverage_command`.
2. Verify zero coverage regression mechanically:
   ```bash
   <skill-dir>/scripts/certify coverage compare .cache/certify/<session>/baseline-coverage.<ext> <current-coverage-artifact> --json
   ```
3. If `regressed: true` (any production file, line, branch, or function dropped), **revert or revise the batch immediately** until every production metric and covered location is restored. Never average a drop in one file against a gain elsewhere. *(Exception: deleting a zero-assertion smoke test or trivial getter that was the sole caller of a line intentionally drops that line—confirm explicitly with the user before proceeding rather than silently dropping coverage.)*
4. Record the batch in `.cache/certify/<session>/changes.md`.

## Step 4: Survivor audit, close ledger, and report

1. Run a second pass over every surviving test in scope: confirm each still answers *what locally owned behavior or boundary contract would regress without this test?*
2. Verify the final diff touches only test files, test helpers, and fixtures, and re-run `<skill-dir>/scripts/certify footprint <target> --json`.
3. Update resolved ledger findings (`<skill-dir>/scripts/certify ledger update <ID> --status fixed --note "..."`).
4. Delete `.cache/certify/<session>/` once all closing checks pass and report before/after footprint, exact coverage comparison, pruned tests by category with survivor mappings, and any unsettled items.
