# Certify Cover

From a **clean, post-cleanup coverage baseline**, add focused contract tests for critical uncovered locally owned functionality—both happy paths and failure modes—and mechanically prove the predicted measurable coverage gain.

**Hard boundaries:**
- Always run from a fresh baseline separate from `prune` or `consolidate` so coverage gains are measured honestly.
- **Reuse existing scaffolding & never duplicate harnesses:** Inspect `existing_scaffolding` and `duplicated_harnesses` from `certify footprint` (`test_utils/`, `tests/common/`, `src/test/helpers.*`, existing `Mock*`/`Fake*`/`setup` helpers) before writing any test helper or fake. Extend existing harnesses rather than writing inline mock servers, duplicating `setup()`/`Mock*`/`renderPage`, or repeating `vi.mock` boilerplate.
- **Table-driven by default for repetitive checks; cohesive single-contract tests:** When covering 2+ input, permission, validation, parser, or error variants of the same rule, **write an idiomatic table-driven / parameterized test** (`for (name, input, want) in [...]` in Rust, `test.each`/`it.each` in TS/JS, `[]struct` + `t.Run` in Go, `@pytest.mark.parametrize` in Python, `@ParameterizedTest` in Java/Kotlin, `[Theory]`/`[InlineData]` in C#) instead of copy-pasting one-off test functions. Keep each test focused on one coherent contract so failures localize cleanly—never pack unrelated workflows sequentially into a kitchen-sink test, never call `unmount()` mid-test to cram a second scenario into the same `it(...)`, never stuff mock-HTTP-server integration tests into production `src/` `#[cfg(test)]` blocks (put them in `tests/`), and never hand-roll multi-hundred-line fake third-party protocol servers (GCS/S3/Azure/raw TCP HTTP/1.1) just to chase `lcov` lines. *(Do not split cohesive test files or clean table-driven tests purely for line count.)*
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
3. Reachable through a stable public interface with a clear, observable assertion (checking state, output, or exact error contract—never `is_ok()` alone) **without** hand-rolling a massive fake third-party protocol server or mocking 4+ sibling components.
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
2. Run `<skill-dir>/scripts/certify footprint --diff --json` and inspect `sprawl_signals`, `repeated_module_mocks`, and `duplicated_harnesses`: fix any newly introduced duplicated harness/helper, one-off repetitive test cluster that should be table-driven, kitchen-sink multi-contract test (inspect `long_tests` by content—clean table-driven tests are fine), inline mock-server test in `src/`, mid-test `unmount()`, or duplicated inline mock server before finishing.
3. Confirm new tests are deterministic (no sleeps, wall-clock leaks, or shared global state), close resolved `T<n>` ledger IDs, delete `.cache/certify/<session>/` once checks pass, and report the exact before/after coverage gains per file, reused scaffolding, and behaviors protected.
