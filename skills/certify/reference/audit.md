# Certify Audit

Run an isolated **test-suite audit** across **any target**—a branch/PR diff (`audit diff` / `audit pr`), a test suite or directory (`audit <target>`), or the entire repository (`audit` / `audit --all`)—evaluating all 5 categories (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`), persisting findings to `.certify/ledger.json`, and outputting a phase-separated action plan. Do not edit tests or production code during the audit.

## Step 1: Resolve scope and gather deterministic baseline

- **Whole repository (default / `--all`) or suite/path (`<target>`):** full empirical audit with footprint + canonical coverage baseline.
- **Diff / PR (`diff` or `pr`):** fast diff-scoped audit of branch + uncommitted test changes and missing contract tests on newly changed critical production paths (no slow full-repo coverage run required unless explicitly requested).

Run simple, unchained commands in the main session:

```bash
# Whole repo or explicit suite/path:
<skill-dir>/scripts/certify footprint <target-or---all> --json
<skill-dir>/scripts/certify ledger list --status open --json

# Or diff / PR:
<skill-dir>/scripts/certify footprint --diff --json
<skill-dir>/scripts/certify ledger list --status open --json
<skill-dir>/scripts/certify diff --out /tmp/certify-audit-diff.patch --json
```

For full/scoped audits (not fast diff-only runs), if `.certify/config.json` defines `coverage_command` (or a suite-specific coverage command):
1. Run the canonical `coverage_command` once in the main session, note total wall-clock runtime and the **top 5–10 slowest test files or cases** from runner timing output (if emitted), and confirm the suite passes (if already red, report the failing tests clearly and note that a valid coverage baseline cannot be established until green).
2. Parse the coverage artifact and write a concise summary + uncovered clusters to `/tmp/certify-audit-coverage.json`:
   ```bash
   <skill-dir>/scripts/certify coverage summary <coverage-artifact> --json
   ```
3. If no `coverage_command` is configured, run `test_command` (when configured) to confirm green status and capture slow-test timings, proceed using code inspection, and note `"Measured coverage: not configured (gap analysis from code inspection only)"` as a limitation.
4. For large suites, initialize `.cache/certify/<session>/` per [run-format.md](run-format.md) and copy the raw baseline coverage artifact there so follow-up Act commands can reuse it cleanly.

Delete `/tmp/certify-audit-diff.patch` and `/tmp/certify-audit-coverage.json` after the audit finishes.

## Step 2: Run isolated fresh-context audit

**Hard invariant:** Delegate code and test inspection to **one fresh read-only sub-agent** (`invoke_subagent`, TypeName `research`). Only fall back inline if no sub-agent tool is exposed, and prefix the report with `⚠️ DEGRADED: inline audit (no sub-agent tool exposed)`.

Instruct the sub-agent to:
1. **No-shell constraint:** Use **`read_file` ONLY—never run shell commands or test runners**. Pass the exact list of test files, inline-test files, production files, `existing_scaffolding` (shared test helpers/harnesses from `footprint`), `reliability_signals`, `sprawl_signals`, `repeated_module_mocks`, `duplicated_harnesses`, slow-test timing hotspots (when captured), `/tmp/certify-audit-diff.patch` (when auditing a diff/PR), and `/tmp/certify-audit-coverage.json` (when captured) directly in the prompt.
2. Read `<skill-dir>/reference/test-anti-patterns.md`, `<skill-dir>/reference/scoring-rubric.md`, and `.certify/config.json` (if present) first.
3. **Large-Suite Hotspot & Sharding Rule *(when `footprint` scans `> 60` test files or `> 150` production files and scope is not `diff`)*:** Do NOT try to read every file in one sub-agent pass. Either shard parallel read-only sub-agents by suite (1 sub-agent per suite, merging into one unified report) OR focus the single pass on the highest-risk hotspots: suites/files with the largest uncovered line clusters, highest `sprawl_signals` or `reliability_signals`, slowest test runtimes, and largest test LOC. Explicitly report which suites were audited in depth and offer targeted follow-ups (`/certify audit <suite>`) for any deferred suites.
4. **Diff Attribution Rule *(when scope is `diff` / `pr`)*:** Rate **only** test defects introduced or worsened by this diff (including new sprawl, mega-tests, reinvented mock servers/scaffolding duplicating `existing_scaffolding`, or critical locally owned production behavior added/modified in this diff that lacks contract test coverage). Do not penalize untouched pre-existing test debt.
5. **Coverage Selectivity & ROI Rule:** Only emit `coverage` findings for high-value locally owned logic with concrete failure consequences (`P0`/`P1`, or targeted `P2` edge cases). Do **not** flood the ledger with `P3` helper coverage or thin third-party cloud/SDK wire adapters that would require hand-rolling multi-hundred-line fake protocol servers just to turn `lcov` green.
6. Review the scope as a **set of locally owned behavioral claims** (grouped by owned behavior, not just filename):
   - **`signal`:** exact duplicates, pedantic literal permutations on the same branch/outcome, trivial getters, zero-assertion smoke tests, dependency-only tests proving external library behavior (`prune`).
   - **`redundancy`:** overlapping valid cases across copy-pasted boilerplate, **one-off repetitive small test functions that belong in a table-driven / parameterized test**, redundant heavy fixtures dominating wall-clock runtime, **duplicated harnesses (`setup`, `Mock*`/`Fake*`/`Stub*`, `renderPage`) or reinvented inline mock servers and repeated `vi.mock`/`jest.mock` boilerplate bypassing `existing_scaffolding`**, **kitchen-sink multi-contract tests / mid-test `unmount()` packing** (treat `long_tests` strictly as a pointer to inspect content—never flag a clean table-driven test or cohesive test file purely on line count), and **inline mock-server integration tests (`inline_integration_server`) in `src/`** (`consolidate`).
   - **`assertions`:** weak/vacuous assertions (`is_ok()` / `200` without verifying state or error semantics), tautological mocks, over-mocking 4+ sibling modules/components, and implementation-coupled assertions checking private helpers, mock call counts, call order, or static source layout (`tighten`).
   - **`reliability`:** shared mutable state, leaked globals/env/files/DB rows, hardcoded ports, external network/host coupling, and test-order/parallel contention (`isolate`); async race conditions, unordered collection/SQL assertions, unseeded randomness, clock/timezone drift, and arbitrary timing waits (`harden`).
   - **`coverage`:** inspect uncovered line/branch clusters (from coverage report when available) alongside production code to identify critical locally owned functionality at risk—happy paths AND failure modes, auth denials, invalid state transitions, idempotency, error recovery, boundary translation—each naming a concrete scenario, observable assertion, stable interface, existing scaffolding to reuse, and expected coverage delta (`cover`). Flag untestable production code lacking a stable interface as a design blocker rather than suggesting internal mocks.
   - Check `fixed`, `still_open`, or `partially_fixed` for any overlapping open ledger findings.
7. Return:
   - **Executive Diagnosis**: blunt 2–3 sentence read of suite signal, assertion fidelity, reliability, and behavioral coverage.
   - **Claim Inventory Highlights**: concise breakdown of tests by classification (`keep`, `prune`, `consolidate`, `tighten`, `isolate`, `harden`, `unsettled`).
   - **Prior Findings Check** *(if any overlapped)*
   - **Findings** (`P0`|`P1`|`P2`|`P3`, each assigned to **one primary category**, with `suite`, `files`, `title`, `why`, `fix`, `action`, `coverage_evidence`, `expected_delta`).
   - **What Holds Cleanly**: 2–3 concrete tests or suites worth preserving.
   - **Constraint**: never invent findings when the suite is strong; never emit a pass/fail verdict.

## Step 3: Score, persist, and deliver the full report

Validate findings against `.certify/config.json` waivers and [scoring-rubric.md](scoring-rubric.md). Compute the `1–4` rating mechanically via `certify score`, persist via `certify ledger add` / `update`, delete temp files, and present the complete audit in chat:

1. **Header**: `Rating: <rating>/4 | Findings: <P0> P0, <P1> P1, <P2> P2, <P3> P3 | Method: fresh-subagent (<conversationId>) | Scope: <scope>`
2. **Category Ratings Table** (all 5 categories: `coverage`, `assertions`, `redundancy`, `signal`, `reliability`, each `1–4`, `4` = best) + footprint & coverage snapshot (explicitly noting any unmeasured coverage dimensions).
3. **Executive Diagnosis** + **Prior Findings Check** *(if applicable)*
4. **Findings** (grouped `P0` → `P1` → `P2` → `P3`, with `T<n>` ledger IDs and clickable file links).
5. **Recommended Actions (Phase-Separated Ordered Sequence)**:
   - **Phase 1 — Isolate, Harden & Reduce (baseline-preserving):** `isolate` / `harden` (if state leaks or flakiness block clean runs), then `consolidate` & `prune` (strictly before adding new coverage so coverage non-regression stays honest), then `tighten` (upgrade weak/coupled assertions on survivors).
   - **Phase 2 — Close Critical Gaps (fresh baseline):** `cover` for confirmed critical uncovered functionality (never mixed into Phase 1).
   - **Design Blockers (Production):** list any untestable production designs separately (outside `certify`'s edit scope).
   - Skip commands with zero findings. End with `/certify audit <scope>` as the single re-verification step if changes were recommended.
6. **What Holds Cleanly** + **Ledger line** (`Open ledger: X P0, Y P1, Z P2, W P3`).

## Step 4: Ask targeted triage questions (always last)

Skip only when there are 0 actionable findings or on a non-interactive run. Ask **2–3 concrete questions** (priority/phase selection, execution mode, waivers/off-limits files).
