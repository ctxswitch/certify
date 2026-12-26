# Certify Scoring & Severity Rubric

Use this rubric in `audit` (whether auditing a branch/PR diff, suite, path, or full repo) so severities and `1–4` ratings stay calibrated and mechanically consistent across runs.

Certify reports a **`1–4` rating (`4` = best)** alongside exact `P0`–`P3` counts—**no pass/fail verdict**. Let the user decide what to act on.

## 1. Five Orthogonal Categories (One Primary Category Per Finding)

Assign every finding to **exactly one** primary category—never double-count one issue across two categories:

| Domain | Category | Owns these defects | Action |
|---|---|---|---|
| **Proof** | `coverage` | Critical reachable locally owned functionality missing tests—including error paths, auth denials, invalid state transitions, boundary rules, idempotency, recovery, and boundary translation | `/certify cover` *(or production design note if no stable interface exists)* |
| **Proof** | `assertions` | Weak/vacuous checks (`is_ok()` without verifying outcome), tautological mocks, and implementation-coupled assertions (private internals, mock call counts, call order, static source checks) | `/certify tighten` *(or `/certify prune` if already covered elsewhere)* |
| **Efficiency** | `redundancy` | Exact duplicate tests, overlapping cases fragmented across copy-pasted boilerplate, one-off repetitive tests that should be table-driven, redundant heavy fixtures, duplicated harnesses/reinvented mock servers bypassing shared helpers, kitchen-sink multi-contract tests, and inline mock-server integration tests in `src/` | `/certify prune` (exact duplicates) or `/certify consolidate` (merge overlapping cases/helpers, convert to table-driven, reuse shared scaffolding, split kitchen-sink multi-contract tests) |
| **Efficiency** | `signal` | Pedantic literal permutations hitting the same branch/outcome, trivial getters, zero-assertion smoke tests, and dependency-only tests proving external package behavior | `/certify prune` |
| **Reliability** | `reliability` | Flaky or environment-coupled execution: shared mutable state, order/parallel contention, leaked env/files/ports/network (`isolate`); async races, unordered collection/SQL assertions, unseeded randomness, clock/timezone drift, or timing waits (`harden`) | `/certify isolate` or `/certify harden` |

## 2. Calibrated Severity Definitions (`P0` – `P3`)

- **`P0` (rating value `1`) — False Proof or Critical Unprotected Risk:**
  - Critical security, authorization, workspace/tenant isolation, or data-integrity behavior completely untested (verified by coverage/inspection).
  - Test suite or critical test group that passes vacuously (mocks away the real system under test or asserts nothing meaningful) giving false green confidence.
  - Severe nondeterminism or shared-state corruption breaking CI or hiding real failures.
- **`P1` (rating value `2`) — Material Proof, Signal, or Reliability Defect:**
  - Critical locally owned behavior, error contract, or state-transition failure mode uncovered (with concrete consequence and named uncovered locations when coverage is available).
  - Weak assertions on important behavior (checking only `200`/`is_ok()`) or pervasive implementation-coupled mock tests that break on behavior-preserving refactors.
  - Heavy-fixture duplication (e.g. spinning up separate DBs/servers per trivial check) materially inflating runtime/maintenance cost, duplicated harnesses or reinvented inline mock servers bypassing shared scaffolding (`test_utils/`, `tests/common/`, `src/test/`), kitchen-sink multi-contract tests masking independent failures, inline mock-server integration tests stuffed in `src/`, or widespread copy-pasted test/mock blocks. *(Never flag cohesive test files or table-driven tests purely on line count.)*
  - Flaky test failing under isolation, shuffled order, parallel runs, or repeated stress due to shared state, env/port/network leaks, async races, unordered assertions, unseeded randomness, or timing waits.
- **`P2` (rating value `3`) — Localized Cleanup or Minor Gap:**
  - Localized redundant duplicates, pedantic literal permutations, trivial getter tests, or dependency-only tests that can be pruned without losing coverage.
  - Localized overlapping cases that can be cleanly consolidated into a table-driven/parameterized test.
  - Secondary edge-case or error-mapping coverage gap with moderate impact.
- **`P3` (rating value `4`) — Informational Note / Optional Polish:**
  - Minor test-readability or fixture-hygiene note worth recording without requiring immediate action.
  - **Anti-padding rule:** Never invent `P2`/`P3` items to avoid giving a genuine `4/4`.

## 3. Mechanical `1–4` Median Rating Formula

Never pick ratings by gut feel. Map each open finding in scope to its `1–4` value and compute the **median** via `<skill-dir>/scripts/certify score <findings-file> --json`:

| Severity | Rating Value | Meaning |
| :---: | :---: | --- |
| **`P0`** | **1** | Critical risk / false proof |
| **`P1`** | **2** | Material test defect |
| **`P2`** | **3** | Minor cleanup |
| **`P3`** *(or 0 findings)* | **4** | Clean / informational only |

- **Per-category rating (`1–4`):** median of mapped values of open findings in that category (`4` if zero findings).
- **Overall rating (`1–4`):** median of mapped values across all open findings in scope (`4` if zero findings).
- **Even-count tie-breaker:** round `.5` medians down conservatively (`Math.floor((a + b) / 2)`).
- **Uniform scope:** `audit` rates all 5 categories whether scoped to a diff/PR, a suite, or the full repository.
- **No verdicts:** Always display the `1–4` rating alongside exact severity counts (`P0`, `P1`, `P2`, `P3`) and let the user decide.
