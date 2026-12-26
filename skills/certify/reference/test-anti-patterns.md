# Certify Anti-Patterns & Diagnostic Tests

Load this before evaluating tests (`audit`) and immediately before modifying tests (`prune`, `consolidate`, `tighten`, `isolate`, `harden`, `cover`).

## The Five Diagnostic Tests

Run these concrete questions against every non-trivial test or test group in scope:

1. **The Claim Test (Distinct Local Behavior)**
   *What specific, locally owned rule, state transition, error contract, or boundary translation would regress unnoticed if this test were deleted?*
   If the answer is "none", "already proved by test X with equal or stronger assertions", or "only checks how a third-party library behaves", the test is a `prune` candidate.
2. **The Mutation Test (Assertion Strength)**
   *If you subtly break the production logic (flip a condition, skip persisting a field, return the wrong error code, bypass an auth check), does this test actually fail?*
   If the test stays green because it only asserts `is_ok()` / `200` / non-null or mocks away the real code, it is an `assertions` defect (`tighten`).
3. **The Refactor-Survival Test (Implementation Coupling)**
   *If you rename a private helper, change internal call order, or swap an internal data structure without changing externally observable behavior, does this test break?*
   If yes—and that internal detail is not an intentional public contract—the test is coupled to implementation (`tighten`).
4. **The Scaffolding, Harness & Table-Driven Test (Reuse & Cohesion)**
   *Does this test reuse existing shared harnesses/helpers (`test_utils/`, `tests/common/`, `src/test/helpers.*`) rather than duplicating a `setup()`/`Mock*`/`Fake*` harness or inline server, use **table-driven / parameterized cases** for repetitive input/state/error variants instead of copy-pasted one-off test functions, and keep each test focused on one coherent contract rather than packing unrelated workflows sequentially?*
   Duplicated harnesses, reinvented mock servers, repeated module mocks, one-off repetitive test clusters that should be table-driven, inline mock-server integration tests in `src/`, and kitchen-sink multi-contract tests belong to `redundancy` (`consolidate`). Never flag or split a cohesive test file or clean table-driven test purely on line count.
5. **The Isolation & Repeatability Test (Reliability)**
   *Does this test still pass if run alone, in reverse or shuffled order, in parallel, 10 times in a row under CPU load, or on a fresh machine in another timezone?*
   State, env, port, file, or order contamination belongs to `isolate`; async races, unordered assertions, unseeded randomness, clock drift, and timing waits belong to `harden`.

## Concrete Anti-Patterns by Category

### 1. Coverage & Functionality (`coverage`)
- **Happy-path-only testing:** High line coverage on normal inputs while error paths, invalid state transitions, authorization denials, boundary inputs, and recovery logic are untested.
- **Unprotected critical invariants:** Reachable locally owned auth/tenant boundaries, data-integrity rules, idempotency guarantees, ordering invariants, or external boundary translations with zero behavioral test coverage.
- **Missing regression tests:** Bug fixes or subtle parser/state-machine edge cases shipped without a targeted test proving the failure mode stays fixed.
- **Low-ROI fake-protocol-server trap *(do NOT recommend `cover` for these)*:** Never chase `lcov` line coverage on thin third-party SDK/wire adapters by hand-rolling multi-hundred-line fake cloud or protocol servers (e.g., fake GCS/S3/Azure APIs or raw TCP HTTP/1.1 parsers). Those mostly prove the adapter talks to your own fake. Test locally owned request building, signing, or error mapping via small pure unit seams—or flag/waive the thin adapter.
- *(Note: uncovered logging, generated code, trivial forwarding, or impossible defensive branches are NOT critical gaps. Untestable production code lacking a stable interface is a design blocker, not permission to mock internals.)*

### 2. Assertion Quality & Contract Fidelity (`assertions`)
- **Vacuous / rubber-stamp assertions:** Only checking `res.is_ok()`, `err == nil`, HTTP `200`, or `len > 0` without verifying the resulting state, payload, side effect, or exact error code.
- **Tautological mocks:** Stubbing a dependency to return `X` and asserting the test received `X`, or mocking the unit under test so real logic never executes.
- **Over-mocking sibling components:** Mocking 4+ sibling modules/UI components (`vi.mock` / `jest.mock`) until the test only verifies synthetic stubs instead of real behavior.
- **Implementation surveillance:** Asserting private helper calls, internal call order, exact collaborator call counts, internal struct layout, or static source-file structure (imports, filenames, helper names) instead of externally observable behavior.

### 3. Redundancy, Fixture Bloat & Scaffolding Sprawl (`redundancy`)
- **Exact duplicate coverage:** Multiple tests exercising the exact same claim under the same conditions where one survivor's assertions are at least as strong.
- **Fragmented single-assertion suites:** Ten separate test functions spinning up ten separate Postgres databases or temp workspaces to verify minor variations of one contract.
- **CI runtime bloat:** A handful of slow test files dominating suite wall-clock time because they repeatedly bootstrap heavy fixtures (DBs, servers, containers, full builds) for narrow checks that belong in one shared-fixture contract suite.
- **Duplicated harnesses & reinvented scaffolding:** Re-implementing `setup()`, `Mock*`/`Fake*`/`Stub*` structs, fake servers, `renderPage`, or `vi.mock(...)` boilerplate across 2+ test files—or duplicating a helper that already exists in `test_utils/`, `tests/common/`, or `src/test/helpers.*`—instead of reusing or extending one shared harness.
- **One-off test functions instead of table-driven tests:** Writing 4+ copy-pasted small test functions (`test_rejects_empty`, `test_rejects_slash`, `test_rejects_too_long`, ...) that run the same arrange/act/assert skeleton over different inputs, states, or error cases. **Be opinionated:** collapse small repetitive checks into idiomatic table-driven / parameterized tests (`for (case_name, input, expected) in [...]` or `#[rstest]` in Rust, `test.each` / `it.each` in JS/TS, `[]struct` + `t.Run` in Go, `@pytest.mark.parametrize` in Python, `@ParameterizedTest` in Java/Kotlin, `[Theory]`/`[InlineData]` in C#) with descriptive case names in failure output.
- **Kitchen-sink multi-contract tests:** Single test functions that pack multiple unrelated workflows sequentially (`and_and_and` tests) or call `unmount()` mid-test to render unrelated scenarios—so an early assertion failure aborts and hides downstream contracts. *(Judge by content, not line count: a long table-driven test with many clean cases or a single cohesive end-to-end lifecycle test is fine—never split tests or test files solely to meet a line limit.)*
- **Inline integration/mock-server tests in `src/`:** Tests inside production `src/` `#[cfg(test)]` blocks that spin up mock HTTP/TCP servers (`TcpListener`/`axum::serve`) instead of living in crate integration tests (`tests/`). *(Pure unit tests for private logic in `#[cfg(test)]` are fine regardless of length.)*
- **Copy-pasted setup boilerplate:** Duplicated multi-step arrangement blocks drifting across test files instead of clean shared builders or parameterized cases.

### 4. Signal & Noise (`signal`)
- **Pedantic literal permutations:** Testing 15 nearly identical input strings or numbers that hit the exact same rule, branch, risk class, and outcome.
- **Trivial getters & constructors:** Asserting that a plain struct field or constant equals the literal just assigned to it.
- **Dependency behavior tests:** Proving that the language stdlib, ORM, serialization library, or web framework obeys its own documented contract with no local configuration, policy, or error mapping at the boundary.
- **Zero-assertion smoke tests:** Calling a function solely to confirm it does not panic/throw when no crash bug or invariant is actually under test.

### 5. Reliability — Isolation & Determinism (`reliability`)
- **Shared mutable state & order coupling (`isolate`):** Global singletons, module caches, dirty DB tables, uncleaned env vars, or tests that only pass when another test ran first.
- **Host, file, port & network leakage (`isolate`):** Fixed `/tmp/...` paths, hardcoded ports (`:8080`), live external network/DNS calls, local home-directory config reads, or OS-specific path assumptions.
- **Async races & timing fragility (`harden`):** Unsynchronized background tasks/goroutines/promises, or arbitrary `sleep()` / `setTimeout()` waits used instead of explicit barriers, channels, or fake clocks.
- **Unordered assertions, unseeded randomness & clock drift (`harden`):** Asserting exact order on unordered maps/sets/SQL queries without `ORDER BY`, unseeded random generators, or uncontrolled wall-clock/local-timezone comparisons.

## Anti-Rationalization Rules

- **Do not keep tests just because "more tests feel safer."** Unneeded tests slow every refactor and hide real signal.
- **Do not chase a reduction target.** If every test in scope protects a distinct locally owned claim, a clean `4/4` with zero deletions is the right result.
- **Do not suggest coverage-neutral gap tests.** Every `cover` recommendation must name both the locally owned behavior at risk and the specific uncovered lines/branches/functions it will cover.
- **Do not treat old regression tests as untouchable or small tests as automatically suspect.** Keep a small test when it guards a real edge rule; prune an old regression test when a stronger contract test already subsumes it completely.
- **Never edit production code to make cleanup pass.** Surface untestable production designs as findings and keep the diff strictly inside tests, test helpers, and fixtures.
