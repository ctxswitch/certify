# Certify Audit

Run an isolated **test-suite audit** across **any target**—a branch/PR diff (`audit diff` / `audit pr`), a test suite or directory (`audit <target>`), or the entire repository (`audit` / `audit --all`)—evaluating all 5 categories (`coverage`, `assertions`, `redundancy`, `signal`, `reliability`), persisting findings to `.certify/ledger.json`, and outputting a phase-separated action plan. Do not edit tests or production code during the audit.

## Step 1: Resolve scope and gather deterministic baseline

- **Whole repository (default / `--all`) or suite/path (`<target>`):** full empirical audit with footprint + canonical coverage baseline.
- **Diff / PR (`diff` or `pr`):** fast diff-scoped audit of branch + uncommitted test changes and missing contract tests on newly changed critical production paths (no slow full-repo coverage run required unless explicitly requested).

Run simple, unchained commands in the main session:

```bash
# Whole repo or explicit suite/path (pass --coverage <artifact> when runtime coverage is captured so coverage overlays directly onto Prod nodes & audit_shards):
<skill-dir>/scripts/certify footprint <target-or---all> [--coverage <coverage-artifact>] --json
<skill-dir>/scripts/certify ledger list --status open --json

# Or diff / PR:
<skill-dir>/scripts/certify footprint --diff --json
<skill-dir>/scripts/certify ledger list --status open --json
<skill-dir>/scripts/certify diff --json
```

For full/scoped audits (not fast diff-only runs), capture runtime coverage whenever possible:
1. If `.certify/config.json` defines `coverage_command` (or a suite-specific coverage command), run it once in the main session, note total wall-clock runtime and the **top 5–10 slowest test files or cases** from runner timing output (if emitted), and confirm the suite passes (if already red, report the failing tests clearly and note that a valid coverage baseline cannot be established until green).
2. If no `coverage_command` is configured, check whether a fresh coverage artifact already exists in the target scope (e.g., `coverage/lcov.info`, `coverage/cover.out`, `coverage/coverage.xml`, `coverage/coverage-final.json`); otherwise run `test_command` (when configured) to confirm green status and capture slow-test timings, noting `"Measured coverage: not configured (gap analysis from code inspection only)"` as a limitation.
3. Whenever a coverage artifact is produced or found, pass `--coverage <coverage-artifact>` directly into `certify footprint <target> --coverage <coverage-artifact> --json` so runtime line/branch/symbol coverage overlays onto every `Prod` node, `leads.reachability.{uncovered_prod_files, uncovered_prod_symbols}`, and every `audit_shards[].coverage_gaps` (`exercised_uncovered` + `unexercised_prod_files`) with zero repo-wide top-N truncation. (Use `certify coverage summary <coverage-artifact> --json` for compact chat reporting when needed.)
4. For large suites where follow-up Act commands will compare coverage, copy only the raw baseline coverage artifact into `.cache/certify/<session>/baseline-coverage.<ext>` for parent-side `certify coverage compare` calls. **Never** write shard JSONs, leads, or diff patches to `.cache/certify/` or `/tmp/` for sub-agents to read—gitignored and out-of-workspace reads trigger manual user approval prompts.

## Step 2: Run isolated fresh-context audit

**Hard invariant:** Delegate code and test inspection to **one fresh read-only sub-agent** (or parallel shard sub-agents per rule 3). Only fall back inline if no sub-agent tool is exposed, and prefix the report with `⚠️ DEGRADED: inline audit (no sub-agent tool exposed)`.

In the parent session, read `<skill-dir>/reference/test-anti-patterns.md`, `<skill-dir>/reference/scoring-rubric.md`, and `.certify/config.json` (if present) **once**, then instruct each sub-agent:
1. **No-shell & zero-dotdir-read constraint:** Use **read-only file and search tools on tracked repository source and test files ONLY—never run shell commands, and never call `read_file` on `.cache/`, `/tmp/`, `.certify/`, or `.agents/` files**. Pass each shard's exact compact JSON slice directly inline in the prompt: assigned `tests` (with line ranges), owning `files`, `test_files` summary (`doubles.target_reachability`, `shared_state_hygiene`), assigned `signal_keys` + matching `leads` entries, shard-localized `coverage_gaps` (`exercised_uncovered` + `unexercised_prod_files`), relevant `existing_scaffolding`, slow-test hotspots / diff summary (when captured), plus a concise inline summary of the 5-category rubric, paired-pole guardrails, and any active `.certify/config.json` waivers.
2. **Test-Granularity Chunking & Completeness Rule *(only when `test_graph.audit_shards.length > 1`, i.e., `> 45` test cases or `> 4,000` test LOC)*:** Any single crate, service, feature, or PR within `45` tests and `4,000` test LOC runs in **one** fresh read-only sub-agent. Larger scopes are partitioned by `test_graph.audit_shards` (`<= 45` tests and `<= 4,000` test LOC per chunk; oversized files split by contiguous test-case ranges) so each chunk fits comfortably inside single-turn input/output budgets without compaction or scanning. Run multi-chunk audits **serially (1 chunk at a time) or with bounded concurrency (max 2–3 at once)**—never fan out dozens of parallel sub-agents—passing each chunk's data **inline in the prompt** (never via `.cache/` or `/tmp/` files). Every auditor MUST read the setup/imports AND **every assigned `Test` node from start line to end line** (no sampling/skimming) and return:
   - **`test_audit_manifest` *(Anti-Scanning Per-Claim Mutation Gate)*:** one entry per assigned `test.id` (`id`, `line_range`, `verdict: clean|finding`) that **explicitly evaluates every claim inside the test**—never a generic 1-line summary:
     - **`mutation_checks`**: list each behavior claimed by the test title/comments/actions and map it to `(prod_file:line -> exact_test_assertion_line_that_fails_if_broken)`. If deleting or inverting the production behavior still leaves the test green (vacuous assertion, missing check, or precondition never reached), `verdict` MUST be `finding`.
     - **`hygiene`**: cited check of mock/queue resets, global/timer restoration, and async settlement before teardown.
   - **`findings`** and **`dismissed_signals`**: every `signal_key` assigned to the shard must appear in either `findings` or `dismissed_signals` with a cited line and reason.
   - **Parent Completeness Gate:** Before merging shard outputs, mechanically verify `manifest_test_ids === shard.tests.map(t => t.id)` (100% test-case coverage, 0 skipped tests), every `clean` test has concrete `mutation_checks` (no rubber-stamped summaries), and `100%` of `shard.signal_keys` are accounted for; bounce back any incomplete shard before continuing.
   - *(On massive full-repo audits with `> 12` shards where auditing all shards in one pass is impractical, audit the highest-risk shards first and explicitly list deferred shards.)*
3. **Mandatory Two-Pass Evaluation Order (Anti-Anchoring):** Never let the graph signal list replace systematic code & coverage review—anchoring on leads first causes auditors to miss unflagged bugs in normal-looking tests:
   - **Pass 1 — Unanchored Coverage & Code Sweep:** Start from runtime coverage uncovered clusters (when provided) and read the test files and exercised production code directly. Check for missing error/auth/boundary branches, weak or vacuous assertions, async/teardown races, unrestored globals, and chained multi-contract tests *before* triaging graph leads.
   - **Pass 2 — Cross-File Graph Signals & Diff Attribution:** Then evaluate every surfaced signal in `test_graph.leads` (`verification`, `isolation_and_doubles`, `fixtures_and_scope`, `reachability`) plus `existing_scaffolding` specifically for structural and cross-file relationships single-file reading misses (unreset shared mocks/state including `clearAllMocks()` with `*Once` queues, unpaired timer/global/env mutations, interaction-only test cases, unreached doubles & unused named mock exports, conditional test logic, mid-test `unmount()` chained scenarios, duplicated helpers/mocks across files, repeated module mocking, repo-wide scaffolding reuse, oversized logic harnesses, and runtime-uncovered files/symbols). Read the full test file AND its `exercises.files` for every surfaced lead or `> 50`-line diff addition. **Dead-mock verification gate:** before claiming any mock/double is "dead" or "unused by production", verify `doubles.target_reachability` (`sut_reaches` / `unreached_symbols`) and read the SUT source directly—never call a mock dead if production imports/calls it on an untested branch.
   - Rate test defects introduced or worsened by a diff (do not penalize untouched pre-existing debt on unrelated files). Keep findings scoped per suite/crate and defect family.
4. **Coverage Selectivity & ROI Rule:** Only emit `coverage` findings for high-value locally owned logic with concrete failure consequences (`P0`/`P1`, or targeted `P2` edge cases). Do **not** flood the ledger with low-value helper coverage or thin third-party wire adapters that would require building elaborate fake external services just to raise coverage numbers.
5. Review the scope as a **set of locally owned behavioral claims** across all 5 categories (`signal`, `redundancy`, `assertions`, `reliability`, `coverage`) per [test-anti-patterns.md](test-anti-patterns.md) and [scoring-rubric.md](scoring-rubric.md), applying the **Paired-Pole Guardrails** so findings neither ignore real risk nor over-correct into dogma. Treat `test_graph.leads` as **high-recall signals, never verdicts**—evaluate every surfaced signal in real code, emit findings only for verified defects, and include any **verified-benign signals** in `dismissed_signals` (`{ signal_key, files, verdict: "benign", note }`) so Step 3 persists them into `.certify/graph.json` pinned to each file's SHA-256 hash (auto-invalidating whenever a file changes). Also check `fixed`, `still_open`, or `partially_fixed` for any overlapping open ledger findings.
6. Return:
   - **Executive Diagnosis**: blunt 2–3 sentence read of suite signal, assertion fidelity, reliability, and behavioral coverage.
   - **Claim Inventory Highlights**: concise breakdown of tests by classification (`keep`, `prune`, `consolidate`, `tighten`, `isolate`, `harden`, `unsettled`).
   - **Prior Findings Check** *(if any overlapped)*
   - **Findings** (`P0`|`P1`|`P2`|`P3`, each assigned to **one primary category**, with `suite`, `files`, `title`, `why`, `fix`, `action`, `coverage_evidence`, `expected_delta`).
   - **Dismissed Signals** (`signal_key`, `files`, `verdict: "benign"`, `note`) for every surfaced graph signal verified benign in code (persisted into `.certify/graph.json` alongside findings via `certify ledger add`).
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
