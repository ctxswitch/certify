# Certify Tighten

Upgrade weak, vacuous, tautological-mock, and implementation-coupled assertions on **existing flagged tests** so they prove real, externally observable behavior through stable public interfaces—for the **exact same** tested behavior.

**Hard boundaries:**
- Strictly scoped to existing flagged tests (`assertions` findings); do not add new test suites for unrelated uncovered code paths (use [cover.md](cover.md)).
- Never edit production code. If a test is forced to mock internals because production code exposes no stable interface, stop on that test and record a production design blocker instead of keeping or adding internal mocks.

## Step 1: Capture baseline

Read `<skill-dir>/reference/test-anti-patterns.md`.

1. Require the canonical test suite to pass before editing.
2. If `coverage_command` is configured, capture the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.

## Step 2: Diagnose each flagged test

For each target finding (`T<n>` ID or flagged test file), read both the test and the production code it exercises:
- **Weak / vacuous assertions** (`is_ok()`, `err == nil`, HTTP `200`, `len > 0`): identify the exact observable outputs, state transitions, persisted records, or error codes/messages that must hold for the claim to be true.
- **Tautological mocks:** replace stubbed-output assertions with real execution against the locally owned logic (or realistic in-memory/boundary fakes only at true external I/O boundaries).
- **Implementation-coupled assertions:** replace checks on private helpers, internal call order, collaborator call counts, or static source layout with observable contract checks on return values, emitted events, stored state, or public error contracts.

*(If an implementation-coupled test protects no locally owned behavior at all because another contract test already proves it, route it to `/certify prune` instead of rewriting it.)*

## Step 3: Tighten in small batches and verify

Apply assertion upgrades batch by batch:
1. Run the canonical test suite and confirm every tightened test passes cleanly.
2. Verify assertion strength with a mutation check:
   - **If a native mutation runner is already installed in the repo** (e.g., `cargo mutants --file <path>`, `npx stryker run --mutate <path>`, `mutmut run --paths-to-mutate <path>`), run it scoped to the target production file to empirically confirm surviving mutants are killed. Do **not** install heavy mutation tools without asking.
   - Otherwise, perform an explicit mental (or temporary local) mutation check confirming that breaking the production invariant this test guards fails the upgraded assertion.
3. If a coverage baseline was captured, run:
   ```bash
   <skill-dir>/scripts/certify coverage compare .cache/certify/<session>/baseline-coverage.<ext> <current-coverage-artifact> --json
   ```
   Confirm `regressed: false` on the target behavior's production paths (if removing a tautological mock or private-helper test drops coverage only on a dead mock-only branch, explain the exact line explicitly to the user rather than restoring the bad mock).

## Step 4: Close ledger and report

Confirm the diff is strictly limited to tests and test helpers, close resolved `T<n>` ledger IDs, remove `.cache/certify/<session>/` if created, and report each tightened test (old weak/coupled assertion → new observable contract assertion) plus any untestable production design blockers discovered.
