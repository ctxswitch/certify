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

**Hard invariant:** Delegate code and test inspection to **one fresh read-only sub-agent**. Only fall back inline if no sub-agent tool is exposed, and prefix the report with `⚠️ DEGRADED: inline audit (no sub-agent tool exposed)`.

Instruct the sub-agent to:
1. **No-shell constraint:** Use **read-only file and search tools ONLY—never run shell commands or test runners**. Pass the exact list of test files, inline-test files, production files, `existing_scaffolding` (shared test helpers and their declared symbols), the `test_graph` relationship projections (`test_files` with per-test `prod_modules`, `prod_calls`, `local_helpers_used`, `local_helper_loc`, `subject_files`, `assertions`; `duplicate_interface_mocks`; `multi_module_tests`; `overlapping_tests`; `zero_assertion_tests`; `uncalled_prod_symbols`), directional signals (`reliability_signals`, `structure_signals`, `redeclared_helpers`, `mock_signals`), slow-test timing hotspots (when captured), diff patch (when auditing a diff/PR), and coverage summary JSON (when captured) directly in the prompt.
2. Read `<skill-dir>/reference/test-anti-patterns.md`, `<skill-dir>/reference/scoring-rubric.md`, and `.certify/config.json` (if present) first.
3. **Bounded-Attention Sharding Rule *(full repo `> 60` test files, OR multi-suite `diff` touching `> 12` test files across `>= 2` suites/crates)*:** Do NOT cram dozens of test files across multiple crates/suites into one sub-agent pass—one auditor will triage down to 5–6 loud files and skim the rest. Shard parallel read-only sub-agents by suite/crate (1 sub-agent per suite/crate, each receiving its slice of `test_graph` and diff, then merge into one unified report). On very large full-repo audits where sharding all suites is impractical, audit the highest-risk hotspots (`duplicate_interface_mocks`, `multi_module_tests`, high `local_helper_loc`, `reliability_signals`, largest uncovered clusters, slowest tests) and explicitly report deferred suites.
4. **Graph-Driven Verification & Diff Attribution:** Evaluate the actual relationships in `test_graph` rather than guessing from patch hunks alone:
   - For every modified/added test file surfaced by `test_graph` (`duplicate_interface_mocks`, `multi_module_tests`, `overlapping_tests`, `zero_assertion_tests`, high `local_helper_loc`, or `> 50` added test lines), read the **full test file** AND its `subject_files` (the production files it calls) to verify whether local helpers/fakes are disproportionate to the locally owned logic under test or duplicate existing mocks/scaffolding.
   - Rate test defects introduced or worsened by this diff (including extending an already-mixed test file with unrelated subsystems, duplicating a mocked interface that already exists elsewhere, or leaving critical new production logic in `uncalled_prod_symbols` untested). Do not penalize untouched pre-existing debt on unrelated files.
   - **Finding granularity:** Keep findings scoped per suite/crate and defect family—never bundle unrelated crates into one catch-all finding.
5. **Coverage Selectivity & ROI Rule:** Only emit `coverage` findings for high-value locally owned logic with concrete failure consequences (`P0`/`P1`, or targeted `P2` edge cases). Do **not** flood the ledger with low-value helper coverage or thin third-party wire adapters that would require building elaborate fake external services just to raise coverage numbers.
6. Review the scope as a **set of locally owned behavioral claims** across all 5 categories (`signal`, `redundancy`, `assertions`, `reliability`, `coverage`) per [test-anti-patterns.md](test-anti-patterns.md) and [scoring-rubric.md](scoring-rubric.md), applying the **Paired-Pole Guardrails** so findings neither ignore real risk nor over-correct into dogma. Treat `test_graph` relationships and `footprint` signals as **directional leads, never automatic verdicts**—verify each relationship in real code (e.g., a cohesive lifecycle test focused on one subsystem is clean, while a multi-subsystem grab-bag or a large local fake harness/server built to test thin wrappers is a real defect; two mock types implementing the same interface with distinct adversarial fault models may be distinct, while redundant recording mocks are duplicated harnesses). Also check `fixed`, `still_open`, or `partially_fixed` for any overlapping open ledger findings.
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
