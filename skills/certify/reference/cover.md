# Certify Cover

From a **clean, post-cleanup coverage baseline**, add focused contract tests for critical uncovered locally owned functionality—both happy paths and failure modes—and mechanically prove the predicted measurable coverage gain.

**Hard boundaries:**
- Always run from a fresh baseline separate from `prune` or `consolidate` so coverage gains are measured honestly.
- **Reuse existing scaffolding & never duplicate harnesses:** Inspect `existing_scaffolding` and `duplicated_harnesses` from `certify footprint` before writing any test helper, fake, or server. Reuse and extend existing shared harnesses rather than duplicating setup or mock boilerplate per file.
- **Cohesive contracts, table-driven variants & honest boundaries:** Default to idiomatic table-driven / parameterized tests whenever covering multiple input, role, state, or error variants of the same rule instead of copy-pasting one-off test functions. Keep each test focused on one coherent contract so failures localize cleanly (avoid chaining unrelated workflows where an early failure hides downstream regressions), place heavyweight integration harnesses in integration test suites rather than inline inside production source files, and never build elaborate simulations of third-party services just to chase coverage numbers. *(Never split cohesive test files or clean table-driven tests purely for line count.)*
- Never write coverage-neutral tests or line-chasing unit tests for trivial forwarding, logging, generated code, or impossible defensive branches.
- Never mock internals or edit production code when a critical behavior lacks a stable interface—record it as a production design blocker instead.

## Step 1: Capture a fresh baseline & inventory existing scaffolding

Read `<skill-dir>/reference/test-anti-patterns.md` and [run-format.md](run-format.md).

1. Require the canonical test suite to pass before adding tests.
2. Run `<skill-dir>/scripts/certify footprint <target> --json` and inspect `existing_scaffolding` (shared helper crates/modules across the whole repo) and existing tests in the target crate/directory so you reuse existing builders, routers, fake clients, and render wrappers.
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
2. Run `<skill-dir>/scripts/certify footprint --diff --json` and review `sprawl_signals`, `repeated_module_mocks`, and `duplicated_harnesses` as content pointers: resolve any duplicated harness/scaffolding, repetitive one-off tests that belong in a table, chained multi-contract tests hurting failure localization, or heavyweight integration harnesses placed inline inside production source files before finishing.
3. Confirm new tests are deterministic (no sleeps, wall-clock leaks, or shared global state), close resolved `T<n>` ledger IDs, delete `.cache/certify/<session>/` once checks pass, and report the exact before/after coverage gains per file, reused scaffolding, and behaviors protected.
