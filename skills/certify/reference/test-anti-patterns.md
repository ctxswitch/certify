# Certify Anti-Patterns & Diagnostic Tests

Load this before evaluating tests (`review`, `audit`) and immediately before modifying tests (`prune`, `consolidate`, `strengthen`, `stabilize`, `cover`).

## The Five Diagnostic Tests

Run these concrete questions against every non-trivial test or test group in scope:

1. **The Claim Test (Distinct Local Behavior)**
   *What specific, locally owned rule, state transition, error contract, or boundary translation would regress unnoticed if this test were deleted?*
   If the answer is "none", "already proved by test X with equal or stronger assertions", or "only checks how a third-party library behaves", the test is a `prune` candidate.
2. **The Mutation Test (Assertion Strength)**
   *If you subtly break the production logic (flip a condition, skip persisting a field, return the wrong error code, bypass an auth check), does this test actually fail?*
   If the test stays green because it only asserts `is_ok()` / `200` / non-null or mocks away the real code, it is an `assertions` defect (`strengthen`).
3. **The Refactor-Survival Test (Implementation Coupling)**
   *If you rename a private helper, change internal call order, or swap an internal data structure without changing externally observable behavior, does this test break?*
   If yes—and that internal detail is not an intentional public contract—the test is coupled to implementation (`strengthen`).
4. **The Cost-Per-Claim Test (Fixture & Setup Duplication)**
   *Are multiple tests independently spinning up expensive fixtures (databases, HTTP servers, temp repos) or repeating identical setup to check tiny variations of the same contract?*
   Consolidating them into shared-fixture or table-driven contract tests keeps case-level failure reporting while cutting runtime and maintenance cost (`consolidate`).
5. **The Repeat & Reorder Test (Determinism & Isolation)**
   *Does this test still pass if run alone, run 10 times in a row, run in parallel, run in reverse order, or run in a different timezone/under heavy CPU load?*
   Sleeps, wall-clock checks, hardcoded ports, unseeded randomness, or shared mutable globals are `reliability` defects (`stabilize`).

## Concrete Anti-Patterns by Category

### 1. Coverage & Functionality (`coverage`)
- **Happy-path-only testing:** High line coverage on normal inputs while error paths, invalid state transitions, authorization denials, boundary inputs, and recovery logic are untested.
- **Unprotected critical invariants:** Reachable locally owned auth/tenant boundaries, data-integrity rules, idempotency guarantees, ordering invariants, or external boundary translations with zero behavioral test coverage.
- **Missing regression tests:** Bug fixes or subtle parser/state-machine edge cases shipped without a targeted test proving the failure mode stays fixed.
- *(Note: uncovered logging, generated code, trivial forwarding, or impossible defensive branches are NOT critical gaps. Untestable production code lacking a stable interface is a design blocker, not permission to mock internals.)*

### 2. Assertion Quality & Contract Fidelity (`assertions`)
- **Vacuous / rubber-stamp assertions:** Only checking `res.is_ok()`, `err == nil`, HTTP `200`, or `len > 0` without verifying the resulting state, payload, side effect, or exact error code.
- **Tautological mocks:** Stubbing a dependency to return `X` and asserting the test received `X`, or mocking the unit under test so real logic never executes.
- **Implementation surveillance:** Asserting private helper calls, internal call order, exact collaborator call counts, internal struct layout, or static source-file structure (imports, filenames, helper names) instead of externally observable behavior.

### 3. Redundancy & Fixture Bloat (`redundancy`)
- **Exact duplicate coverage:** Multiple tests exercising the exact same claim under the same conditions where one survivor's assertions are at least as strong.
- **Fragmented single-assertion suites:** Ten separate test functions spinning up ten separate Postgres databases or temp workspaces to verify minor variations of one contract.
- **Copy-pasted setup boilerplate:** Duplicated multi-step arrangement blocks drifting across test files instead of clean shared builders or parameterized cases.

### 4. Signal & Noise (`signal`)
- **Pedantic literal permutations:** Testing 15 nearly identical input strings or numbers that hit the exact same rule, branch, risk class, and outcome.
- **Trivial getters & constructors:** Asserting that a plain struct field or constant equals the literal just assigned to it.
- **Dependency behavior tests:** Proving that the language stdlib, ORM, serialization library, or web framework obeys its own documented contract with no local configuration, policy, or error mapping at the boundary.
- **Zero-assertion smoke tests:** Calling a function solely to confirm it does not panic/throw when no crash bug or invariant is actually under test.

### 5. Reliability & Isolation (`reliability`)
- **Timing fragility:** Real `sleep()` / `setTimeout()` waits used to synchronize async work instead of deterministic barriers, channels, fake clocks, or polling with bounded assertions.
- **Clock & randomness leaks:** Uncontrolled `Date.now()` / `Utc::now()` / `time.Now()` comparisons, local-timezone assumptions, or unseeded randomness causing intermittent failures.
- **Shared mutable state:** Global singletons, static counters, shared temp paths, hardcoded ports (`:8080`), environment variable mutations without cleanup, or tests that only pass when run in a specific order.

## Anti-Rationalization Rules

- **Do not keep tests just because "more tests feel safer."** Unneeded tests slow every refactor and hide real signal.
- **Do not chase a reduction target.** If every test in scope protects a distinct locally owned claim, a clean `4/4` with zero deletions is the right result.
- **Do not suggest coverage-neutral gap tests.** Every `cover` recommendation must name both the locally owned behavior at risk and the specific uncovered lines/branches/functions it will cover.
- **Do not treat old regression tests as untouchable or small tests as automatically suspect.** Keep a small test when it guards a real edge rule; prune an old regression test when a stronger contract test already subsumes it completely.
- **Never edit production code to make cleanup pass.** Surface untestable production designs as findings and keep the diff strictly inside tests, test helpers, and fixtures.
