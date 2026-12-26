# Certify Consolidate

Merge valid overlapping test cases and duplicated heavy fixtures/scaffolding (e.g. separate DB spin-ups, duplicated inline HTTP mock servers, repeated `vi.mock` boilerplate, or copy-pasted arrangement blocks) into shared harnesses and clean parameterized contract tests—and break up kitchen-sink mega-tests or inline `#[cfg(test)]` integration bloat in `src/` without hiding distinct failures or dropping coverage.

**Hard boundaries:**
- Keep every distinct locally owned claim intact; do not silently drop edge cases (delete dead duplicates separately via [prune.md](prune.md)).
- Never mix in new tests for uncovered paths during consolidation (use [cover.md](cover.md) separately).
- Never edit production code.

## Step 1: Establish immutable baseline

Read `<skill-dir>/reference/test-anti-patterns.md` and [run-format.md](run-format.md).

1. Require the canonical test suite to pass before editing, and record the **baseline wall-clock runtime** of the canonical test command (plus target-suite timing when slow fixtures are the focus).
2. Capture baseline footprint (`<skill-dir>/scripts/certify footprint <target> --json`).
3. Run the canonical `coverage_command` and save the raw baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.

## Step 2: Plan clean consolidations

For each target group (from ledger `T<n>` IDs or the target scope):
- Inspect `existing_scaffolding` and `duplicated_harnesses` from `certify footprint` first: migrate duplicated `setup()`/`Mock*`/`Fake*` harnesses, inline mock servers, fake clients, or repeated `vi.mock` / router wrappers into the repo's existing shared test helper crate/module (`test_utils/`, `tests/common/`, `src/test/helpers.*`) rather than keeping duplicate local copies.
- **Prefer table-driven / parameterized tests** whenever 2+ small one-off test functions exercise input, validation, parser, authorization, or error variants of one shared rule or contract—always including descriptive case labels so failures name the exact broken case (`for (case_name, ...) in [...]` in Rust, `test.each`/`it.each` in TS/JS, `[]struct` + `t.Run` in Go, `@pytest.mark.parametrize` in Python, `@ParameterizedTest` in Java/Kotlin, `[Theory]`/`[InlineData]` in C#).
- Split kitchen-sink multi-contract tests (packing unrelated workflows sequentially or using mid-test `unmount()` blocks) into focused per-contract tests sharing one clean harness, and move inline mock-server integration tests out of `src/` `#[cfg(test)]` into `tests/`. *(Never split cohesive test files or clean table-driven tests solely for line count.)*
- Consolidate heavy fixtures (Postgres instances, temp repos, mock servers) by sharing read-only setup or isolating per-case state cleanly inside a shared harness—never introduce cross-test state pollution!
- Keep tests separate when combining them would mix unrelated contracts, hide which behavior broke, or force convoluted conditional assertions.

## Step 3: Consolidate in small batches with coverage verification

After **each** batch:
1. Run the consolidated tests (verify individual case names appear clearly on failure, and verify tests remain independent in any order).
2. Run the canonical `coverage_command` and verify zero coverage regression:
   ```bash
   <skill-dir>/scripts/certify coverage compare .cache/certify/<session>/baseline-coverage.<ext> <current-coverage-artifact> --json
   ```
3. If `regressed: true`, revise or revert until every covered location and metric matches or exceeds baseline.
4. Record the batch in `.cache/certify/<session>/changes.md`.

## Step 4: Verify, close ledger, and report

1. Confirm the diff touches only tests, helpers, and fixtures; re-run `<skill-dir>/scripts/certify footprint <target> --json` and record the **post-consolidation wall-clock runtime** of the canonical test command.
2. Close resolved ledger IDs (`certify ledger update <ID> --status fixed`).
3. Delete `.cache/certify/<session>/` once all closing checks pass and report before/after footprint, before/after wall-clock runtime delta, exact coverage comparison, and consolidated groups.
