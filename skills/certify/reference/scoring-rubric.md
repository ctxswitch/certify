# Certify Scoring & Severity Rubric

Use this rubric in `audit` (whether auditing a branch/PR diff, suite, path, or full repo) so severities and `1–4` ratings stay calibrated and mechanically consistent across runs.

Certify reports a **`1–4` rating (`4` = best)** alongside exact `P0`–`P3` counts—**no pass/fail verdict**. Let the user decide what to act on.

## 1. Five Orthogonal Categories (One Primary Category Per Finding)

Assign every finding to **exactly one** primary category—never double-count one issue across two categories:

| Domain | Category | Owns these defects | Action |
|---|---|---|---|
| **Proof** | `coverage` | Critical reachable locally owned functionality missing tests—including error paths, auth denials, invalid state transitions, boundary rules, idempotency, recovery, and boundary translation | `/certify cover` *(or production design note if no stable interface exists)* |
| **Proof** | `assertions` | Weak/vacuous checks (`is_ok()` without verifying outcome), tautological mocks, and implementation-coupled assertions (private internals, mock call counts, call order, static source checks) | `/certify tighten` *(or `/certify prune` if already covered elsewhere)* |
| **Efficiency** | `redundancy` | Overlapping cases across copy-pasted boilerplate, repetitive one-off tests that belong in a table-driven test, redundant heavy fixtures, duplicated harnesses/scaffolding bypassing shared helpers, chained multi-contract tests hurting failure localization, and heavyweight integration harnesses inline in production files | `/certify consolidate` |
| **Efficiency** | `signal` | Exact duplicate tests (subsumed by a stronger survivor), pedantic literal permutations hitting the same branch/outcome, trivial getters, zero-assertion smoke tests, and dependency-only tests proving external package behavior | `/certify prune` |
| **Reliability** | `reliability` | Flaky or environment-coupled execution: shared mutable state, order/parallel contention, leaked env/files/ports/network (`isolate`); async races, unordered collection/SQL assertions, unseeded randomness, clock/timezone drift, or timing waits (`harden`) | `/certify isolate` or `/certify harden` |

## 2. Calibrated Severity Definitions (`P0` – `P3`)

- **`P0` (rating value `1`) — False Proof or Critical Unprotected Risk:**
  - Critical security, authorization, workspace/tenant isolation, or data-integrity behavior completely untested (verified by coverage/inspection).
  - Test suite or critical test group that passes vacuously (mocks away the real system under test or asserts nothing meaningful) giving false green confidence.
  - Severe nondeterminism or shared-state corruption breaking CI or hiding real failures.
- **`P1` (rating value `2`) — Material Proof, Signal, or Reliability Defect:**
  - Critical locally owned behavior, error contract, or state-transition failure mode uncovered (with concrete consequence and named uncovered locations when coverage is available).
  - Weak assertions on important behavior (checking only `200`/`is_ok()`) or pervasive implementation-coupled mock tests that break on behavior-preserving refactors.
  - Heavy-fixture duplication materially inflating CI runtime (e.g. separate heavy DB/server spin-ups per trivial check) or widespread copy-pasted boilerplate blocking maintenance.
  - Flaky test failing under isolation, shuffled order, parallel runs, or repeated stress due to shared state, env/port/network leaks, async races, unordered assertions, unseeded randomness, or timing waits.
- **`P2` (rating value `3`) — Localized Cleanup, Test Structure, or Minor Gap:**
  - Localized exact duplicates, pedantic literal permutations, trivial getter tests, or dependency-only tests that can be pruned without losing local proof.
  - Duplicated local test harnesses/scaffolding bypassing `existing_scaffolding`, repetitive one-off test functions that should be table-driven, chained multi-contract tests hurting failure localization, or heavyweight integration harnesses placed inline inside production source files. *(Judge by content—never flag cohesive test files or table-driven tests purely on line count.)*
  - Secondary edge-case or error-mapping coverage gap with moderate impact.
- **`P3` (rating value `4`) — Informational Note / Optional Polish:**
  - Minor test-readability or fixture-hygiene note worth recording without requiring immediate action.
  - **Anti-padding rule:** Never invent `P2`/`P3` items to avoid giving a genuine `4/4`.

## 3. Mechanical `1–4` Monotonic Rating Formula

Never pick ratings by gut feel. Map each open finding in scope to its `1–4` value and compute the **worst-severity floor (`min`)** via `<skill-dir>/scripts/certify score <findings-file> --json`:

| Severity | Rating Value | Meaning |
| :---: | :---: | --- |
| **`P0`** | **1** | Critical risk / false proof |
| **`P1`** | **2** | Material test defect |
| **`P2`** | **3** | Minor cleanup / structure |
| **`P3`** *(or 0 findings)* | **4** | Clean / informational only |

- **Per-category rating (`1–4`):** minimum mapped value of open findings in that category (`4` if zero findings or `P3`-only).
- **Overall rating (`1–4`):** minimum mapped value across all open findings in scope (`4` if zero findings or `P3`-only).
- **Strictly monotonic:** minor `P2`/`P3` notes can never mask a `P0`, and fixing findings can never lower a rating.
- **Uniform scope:** `audit` rates all 5 categories whether scoped to a diff/PR, a suite, or the full repository.
- **No verdicts:** Always display the `1–4` rating alongside exact severity counts (`P0`, `P1`, `P2`, `P3`) and let the user decide.
