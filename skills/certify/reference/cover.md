# Certify Cover

From a **clean, post-cleanup coverage baseline**, add focused contract tests for critical uncovered locally owned functionality—both happy paths and failure modes—and mechanically prove the predicted measurable coverage gain.

**Hard boundaries:**
- Always run from a fresh baseline separate from `prune` or `consolidate` so coverage gains are measured honestly.
- Follow the **Paired-Pole Guardrails** in [test-anti-patterns.md](test-anti-patterns.md): inspect and reuse `existing_scaffolding` from `certify footprint` first, default to table-driven / parameterized cases for repetitive variants, keep each test focused on one coherent contract, place heavyweight integration harnesses in integration test suites, never build elaborate fake third-party services just to chase coverage, and never split cohesive files purely for line count.
- Never write coverage-neutral tests or line-chasing unit tests for trivial forwarding, logging, generated code, or impossible defensive branches.
- Never mock internals or edit production code when a critical behavior lacks a stable interface—record it as a production design blocker instead.

## Step 1: Capture a fresh baseline & inventory existing scaffolding

Read `<skill-dir>/reference/test-anti-patterns.md` and [run-format.md](run-format.md).

1. Require the canonical test suite to pass before adding tests.
2. Run `<skill-dir>/scripts/certify footprint <target> --json` and inspect `existing_scaffolding` (repo-wide shared test helpers/harnesses) plus existing tests in the target module so you reuse and extend shared harnesses instead of duplicating setup.
3. Run the canonical `coverage_command` and save the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.
4. Inspect uncovered clusters (`<skill-dir>/scripts/certify coverage summary .cache/certify/<session>/baseline-coverage.<ext> --json`) and open `coverage` findings in `.certify/ledger.json`.

## Step 2: Validate every gap before writing tests

Confirm each target gap meets **all** criteria:
1. Reachable and locally owned by this repository.
2. Concrete failure consequence (broken authorization/isolation, corrupted/lost data, invalid state transition, ordering/idempotency break, failed recovery, or wrong external boundary translation).
3. Reachable through a stable public interface with a clear, observable assertion (checking state, output, or exact error contract—never `is_ok()` alone) **without** building an elaborate fake third-party service or over-mocking the collaborators under test.
4. Names the **specific uncovered file, lines, branch, or function** expected to become covered, plus which **existing harness/helper** it will reuse (or where a single shared helper will live if genuinely absent).

Organize tests by domain/subsystem (only splitting files when they mix unrelated concerns—never for raw line count) and keep individual tests focused on one coherent contract or one clean table-driven rule sharing a reusable harness.

## Step 3: Write focused tests and prove the coverage delta

Add tests in small behavior-level batches (preferring focused PRs/commits rather than dumping 15 unrelated gaps into one multi-thousand-line commit). After **each** batch:
1. Run focused tests and the canonical `coverage_command`.
2. Compare against the fresh baseline:
   ```bash
   <skill-dir>/scripts/certify coverage compare .cache/certify/<session>/baseline-coverage.<ext> <current-coverage-artifact> --json
   ```
3. Verify:
   - `regressed: false`
   - `gains` explicitly includes the predicted file and previously uncovered lines/branches/functions. If the test produced zero coverage gain at the target location, revise or remove it—do not keep a test that failed to reach the target behavior.

## Step 4: Mechanical self-check, close ledger, and report

1. Run `<skill-dir>/scripts/certify diff --json` and confirm **`prod_files_changed` is empty** (zero production code edits mixed into the test pass).
2. Review your added tests against the **Paired-Pole Guardrails** in [test-anti-patterns.md](test-anti-patterns.md) (`existing_scaffolding` reused, table-driven variants where repetitive, one coherent contract per test, no elaborate fake third-party services, no inline integration harnesses in production files).
3. Confirm new tests are deterministic, close resolved `T<n>` ledger IDs, delete `.cache/certify/<session>/` once checks pass, and report the exact before/after coverage gains per file, reused scaffolding, and behaviors protected.
