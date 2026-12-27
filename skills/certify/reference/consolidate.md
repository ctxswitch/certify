# Certify Consolidate

Merge overlapping test cases and duplicated heavy fixtures or harnesses (databases, mock servers, shared setup/mock boilerplate) into shared scaffolding and clean parameterized contract tests—and separate chained multi-contract tests or inline integration harnesses placed inside production source files—without hiding distinct failures or dropping coverage.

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
- Inspect `test_graph.leads` (`isolation_and_doubles.{duplicate_interface_doubles, repeated_module_doubles, heavy_double_outliers}`, `fixtures_and_scope.{logic_fixture_outliers, redeclared_fixtures, similar_fixtures, near_duplicate_tests, overlapping_prod_targets, unused_local_fixtures, scope_outliers, size_outliers, table_driven_candidates}`) plus `existing_scaffolding` from `certify footprint` as directional leads: verify in code and migrate duplicated mock implementations, fake harnesses, or repeated setup/mock boilerplate into shared test scaffolding rather than keeping duplicate local copies.
- **Default to table-driven / parameterized tests** whenever multiple small one-off test functions exercise input, validation, parser, authorization, or error variants of one shared rule—always including descriptive case labels so failures name the exact broken case.
- Separate chained multi-contract tests (where unrelated workflows are run sequentially and an early failure masks downstream assertions) into focused per-contract tests sharing one clean harness, and move heavyweight integration harnesses out of inline unit-test blocks in production files into integration test suites. *(Over-correction guard: never build an opaque custom test DSL that hides test intent, and never split cohesive test files or clean table-driven tests solely for line count.)*
- Consolidate heavy fixtures by sharing read-only setup or isolating per-case state cleanly inside a shared harness—never introduce cross-test state pollution!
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

1. Confirm the diff touches only tests, helpers, and fixtures; re-run `<skill-dir>/scripts/certify footprint <target> --json` and verify before/after `test_graph.leads` delta (`duplicate_interface_doubles`, `repeated_module_doubles`, `redeclared_fixtures`, `similar_fixtures`, `near_duplicate_tests`, `overlapping_prod_targets`, `logic_fixture_outliers`, `scope_outliers`, `table_driven_candidates`) alongside post-consolidation wall-clock runtime.
2. **No silent partial closes:** Only mark a `T<n>` ledger ID `fixed` when every part of its fix is actually resolved; report any unaddressed sub-item explicitly as `DEFERRED` with its blocker and keep the finding open.
3. Delete `.cache/certify/<session>/` once all closing checks pass and report before/after footprint & graph delta, before/after wall-clock runtime delta, exact coverage comparison, and consolidated groups.
