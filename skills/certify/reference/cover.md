# Certify Cover

From a **clean, post-cleanup coverage baseline**, add focused contract tests for critical uncovered locally owned functionality—both happy paths and failure modes—and mechanically prove the predicted measurable coverage gain.

**Hard boundaries:**
- Always run from a fresh baseline separate from `prune` or `consolidate` so coverage gains are measured honestly.
- Never write coverage-neutral tests or line-chasing unit tests for trivial forwarding, logging, generated code, or impossible defensive branches.
- Never mock internals or edit production code when a critical behavior lacks a stable interface—record it as a production design blocker instead.

## Step 1: Capture a fresh baseline

Read `<skill-dir>/reference/test-anti-patterns.md` and [run-format.md](run-format.md).

1. Require the canonical test suite to pass before adding tests.
2. Run the canonical `coverage_command` and save the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.
3. Inspect uncovered clusters (`<skill-dir>/scripts/certify coverage summary .cache/certify/<session>/baseline-coverage.<ext> --json`) and open `coverage` findings in `.certify/ledger.json`.

## Step 2: Validate every gap before writing tests

Confirm each target gap meets **all** criteria:
1. Reachable and locally owned by this repository.
2. Concrete failure consequence (broken authorization/isolation, corrupted/lost data, invalid state transition, ordering/idempotency break, failed recovery, or wrong external boundary translation).
3. Reachable through a stable public interface with a clear, observable assertion (checking state, output, or exact error contract—never `is_ok()` alone).
4. Names the **specific uncovered file, lines, branch, or function** expected to become covered.

Prefer **one coherent behavior test** covering an entire uncovered rule/cluster over fragmented line-by-line unit tests.

## Step 3: Write focused tests and prove the coverage delta

Add tests in small behavior-level batches. After **each** batch:
1. Run focused tests and the canonical `coverage_command`.
2. Compare against the fresh baseline:
   ```bash
   <skill-dir>/scripts/certify coverage compare .cache/certify/<session>/baseline-coverage.<ext> <current-coverage-artifact> --json
   ```
3. Verify:
   - `regressed: false`
   - `gains` explicitly includes the predicted file and previously uncovered lines/branches/functions. If the test produced zero coverage gain at the target location, revise or remove it—do not keep a test that failed to reach the target behavior.

## Step 4: Verify reliability, close ledger, and report

Confirm new tests are deterministic (no sleeps, wall-clock leaks, or shared global state), touch only test files/helpers/fixtures, close resolved `T<n>` ledger IDs, delete `.cache/certify/<session>/` once checks pass, and report the exact before/after coverage gains per file and behavior protected.
