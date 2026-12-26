# Certify Anti-Patterns & Diagnostic Tests

Load this before evaluating tests (`audit`) and immediately before modifying tests (`prune`, `consolidate`, `tighten`, `isolate`, `harden`, `cover`).

## Paired-Pole Guardrails (Anti-Oscillation)

Every Certify decision sits between two failure modes. Before auditing or editing tests, verify you are not swinging past the sweet spot into the opposite pole:

| Axis | Under-correction (neglect) | Over-correction (dogma) | Sweet-spot criterion |
|---|---|---|---|
| `cover` ↔ `prune` | Critical locally owned logic/error paths untested | Coverage-chasing trivial glue or building elaborate fake third-party services | Add tests only for high-value local behavior at honest boundaries; prune zero-value noise without losing local proof |
| Table-driven ↔ Chained mega-tests | Copy-pasted one-off test functions for repetitive input/role/error variants | Chaining unrelated workflows sequentially so failure #1 hides downstream regressions | One test per coherent contract; idiomatic table-driven / parameterized cases for variants of that contract |
| Shared harnesses ↔ Opaque test DSLs | Duplicating setup helpers, fake servers, or mock boilerplate across files | Hiding arrange/act/assert intent behind a complex custom test framework | Reuse/extend `existing_scaffolding` for plumbing; keep each test's inputs and expected behavior directly visible |
| Realistic doubles ↔ Over-mocking | Hitting live external networks/services in unit or CI tests | Mocking away most collaborators until tests only verify synthetic stubs | Run real locally owned code; stub only at true external I/O boundaries with minimal doubles |
| Cohesion ↔ File-size splitting | Dumping integration-server harnesses inline inside production source files | Splitting cohesive domain test files or clean table-driven tests purely for line count | Organize by domain and unit-vs-integration boundary, never by raw line limits |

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
4. **The Cohesion, Harness & Parameterization Test**
   *Does this test verify one coherent contract (so a failure tells you immediately what broke), reuse existing shared test scaffolding instead of duplicating harnesses or fakes, and use table-driven / parameterized cases when checking repetitive variants of the same rule?*
   Duplicated harnesses, reinvented scaffolding, repetitive one-off test functions that belong in a table, heavyweight integration harnesses placed inline inside production files, and tests chaining unrelated contracts together belong to `redundancy` (`consolidate`). Judge by content—never flag a cohesive test file or clean table-driven test purely on line count.
5. **The Isolation & Repeatability Test (Reliability)**
   *Does this test still pass if run alone, in reverse or shuffled order, in parallel, 10 times in a row under CPU load, or on a fresh machine in another timezone?*
   State, env, port, file, or order contamination belongs to `isolate`; async races, unordered assertions, unseeded randomness, clock drift, and timing waits belong to `harden`.

## Concrete Anti-Patterns by Category

### 1. Coverage & Functionality (`coverage`)
- **Happy-path-only testing:** High line coverage on normal inputs while error paths, invalid state transitions, authorization denials, boundary inputs, and recovery logic are untested.
- **Unprotected critical invariants:** Reachable locally owned auth/tenant boundaries, data-integrity rules, idempotency guarantees, ordering invariants, or external boundary translations with zero behavioral test coverage.
- **Missing regression tests:** Bug fixes or subtle parser/state-machine edge cases shipped without a targeted test proving the failure mode stays fixed.
- **Testing elaborate fakes instead of locally owned behavior *(do NOT recommend `cover` for these)*:** Never chase coverage on thin external-service or SDK wire adapters by building elaborate simulations of third-party protocols or services—those mostly prove your code agrees with your own fake. Test locally owned logic (parsing, signing, policy, request/response translation, error mapping) at the narrowest honest boundary, or waive/flag the thin wire adapter.
- *(Note: uncovered logging, generated code, trivial forwarding, or impossible defensive branches are NOT critical gaps. Untestable production code lacking a stable interface is a design blocker, not permission to mock internals.)*

### 2. Assertion Quality & Contract Fidelity (`assertions`)
- **Vacuous / rubber-stamp assertions:** Only checking `is_ok()`, `err == nil`, HTTP `200`, or `len > 0` without verifying the resulting state, payload, side effect, or exact error code.
- **Tautological mocks:** Stubbing a dependency to return `X` and asserting the test received `X`, or mocking the unit under test so real logic never executes.
- **Over-mocking the collaborators under test:** Stubbing away most of the surrounding modules or component tree until the test verifies synthetic stubs rather than real integrated behavior.
- **Implementation surveillance:** Asserting private helper calls, internal call order, exact collaborator call counts, internal struct layout, or static source-file structure (imports, filenames, helper names) instead of externally observable behavior.

### 3. Redundancy, Harness Duplication & Test Cohesion (`redundancy` → `consolidate`)
- **Fragmented heavy-fixture suites:** Multiple test functions independently bootstrapping expensive fixtures (databases, servers, temp workspaces) to verify minor variations of one contract.
- **CI runtime bloat:** Slow test files dominating suite wall-clock time because they repeatedly bootstrap heavy fixtures for narrow checks that belong in one shared-fixture contract suite.
- **Duplicated harnesses & reinvented scaffolding:** Re-implementing test setup helpers, fakes, mock servers, or module-mock boilerplate across multiple test files—or bypassing shared test scaffolding (`existing_scaffolding`) that already exists in the repo—instead of reusing and extending one shared harness.
- **One-off test functions instead of table-driven tests:** Copy-pasting separate small test functions that repeat the same arrange/act/assert skeleton over different inputs, roles, states, or error cases. **Default to idiomatic table-driven / parameterized tests** (with descriptive case labels in failure output) whenever multiple small checks test variants of the same rule.
- **Chained multi-contract tests (poor failure localization):** Packing unrelated workflows or independent scenarios sequentially into one test so an early failure aborts and hides downstream regressions. *(Judge by content, not length: a long table-driven test or a single cohesive end-to-end lifecycle test is fine—never split tests or files solely for line count.)*
- **Heavyweight integration harnesses inline in production files:** Placing integration-style harnesses (mock servers, network listeners, multi-component wiring) inside inline unit-test blocks in production source files rather than in integration test suites. *(Pure unit tests for private logic in inline test blocks are fine regardless of length.)*
- **Copy-pasted setup boilerplate:** Duplicated multi-step arrangement blocks drifting across test files instead of clean shared builders or parameterized cases.

### 4. Signal & Noise (`signal` → `prune`)
- **Exact duplicate coverage:** Multiple tests exercising the exact same claim under the same conditions where one surviving test's assertions are at least as strong.
- **Pedantic literal permutations:** Testing many nearly identical input strings or numbers that hit the exact same rule, branch, risk class, and outcome.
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
