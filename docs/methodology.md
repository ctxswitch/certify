# Certify Detection Methodology

Certify models a repository's test suite as a deterministic, incremental **5-node, 6-edge Test Relationship Graph** (`.certify/graph.json`) across 13 programming languages. Test-runner assertion, test-double, and stdlib resource primitives populate the `VERIFIES`, `DOUBLES`, and `TOUCHES_RESOURCE` edges; structural classification (`data` vs. `logic` fixtures, loop/parameterized gating, stratified baselines, scope, and reachability) relies on language grammar and graph topology rather than application or web-framework heuristics.

## 1. Motivation

Two approaches dominate automated test review, and both fail on large codebases:

1. **Ad-hoc static pattern scanners** hardcode library names (for example, `httptest.NewServer`, `axum::serve`, `renderHook`) and global thresholds. They overfit to specific stacks, skew badly when pooling heterogeneous languages (such as Go integration suites and React unit suites), confuse static data builders with executable fake servers, and penalize idiomatic table-driven tests.
2. **Unaided LLM reviews** read isolated diffs or single files. Without a cross-file relationship graph, an auditor cannot reliably see that the same interface is already mocked in three other packages, that a 170-line local fake server wraps a 20-line client, that one test exercises six unrelated subsystems, or that new production entrypoints have zero transitive callers.

Certify separates deterministic structural extraction from semantic judgment: the graph provides complete, verifiable cross-file relationships; runtime tools provide coverage and execution timing; and a fresh read-only auditor verifies every surfaced lead against actual source code.

## 2. Literature Foundations & Four Causal Chains

The graph model is derived directly from five foundational software-testing references:

- **Gerard Meszaros**, *xUnit Test Patterns* — Four-Phase Test structure, fixture strategies, Test Double taxonomy, and smell causality (*Assertion Roulette*, *Eager Test*, *Erratic Test*, *Obscure Test*, *Conditional Test Logic*).
- **Titus Winters, Tom Manshreck, Hyrum Wright**, *Software Engineering at Google* — Test sizes (Small/Medium/Large), behavior vs. implementation testing, state vs. interaction testing, hermeticity, and shared-setup brittleness.
- **Martin Fowler**, *Mocks Aren't Stubs* & *The Practical Test Pyramid* — Sociable vs. solitary tests, state verification vs. interaction verification.
- **Steve Freeman & Nat Pryce**, *Growing Object-Oriented Software, Guided by Tests* — Treating excessive test setup and excessive test doubles as structural design feedback.
- **ISTQB / IEEE SWEBOK** — Test levels, structural reachability, and regression non-regression.

These converge on **four causal chains**:

1. **Verification Chain (`leads.verification`)**: A test proves behavior only when it exercises production code and verifies observable outcomes. Splitting `VERIFIES` edges into `state` vs. `interaction` assertions per individual `Test` node (never averaged across files) surfaces `zero_verification_tests`, `interaction_heavy_tests` (`interaction_only` and `interaction_dominated` individual tests), and `sparse_verification_outliers`.
2. **Isolation & Doubles Chain (`leads.isolation_and_doubles`)**: Hermeticity degrades when tests share unreset mutable state, mutate process/global/timer state without paired teardown, mock targets unreachable from the SUT's transitive import tree, touch ambient resources (`TOUCHES_RESOURCE`), or rely on excessive/duplicated substitutes (`DOUBLES`). Surfaces `duplicate_interface_doubles`, `repeated_module_doubles`, `heavy_double_outliers`, `unreached_doubles` (with `doubles.target_reachability` cross-checked against transitive SUT `IMPORTS`), `unreset_shared_state` (with coupled `Test` IDs), per-test `unpaired_env_mutations`, and per-test `resource_exposures`.
3. **Fixtures, Duplication & Scope Chain (`leads.fixtures_and_scope`)**: Test readability, maintainability, and failure localization degrade when tests accumulate executable local harnesses (`Fixture` with `fixture_kind = "logic"`), redeclare shared helpers (including local `setup` clones), duplicate helper/harness bodies under different names (`similar_fixtures` via normalized 4-shingle sketches), copy-paste near-duplicate tests across files (`near_duplicate_tests`), overlap unit and integration suites on the same production symbols (`overlapping_prod_targets`), repeat one-off test variants (`table_driven_candidates` via structural body clustering + shared-target grouping), leave dead helpers behind, or span unrelated production modules. Surfaces `logic_fixture_outliers`, `unused_local_fixtures`, `redeclared_fixtures`, `similar_fixtures`, `near_duplicate_tests`, `overlapping_prod_targets`, `scope_outliers`, `size_outliers`, `conditional_test_logic`, `chained_test_scenarios`, `table_driven_candidates`, and `shared_fixture_fan_in` with zero silent top-N truncation on duplication leads.
4. **Reachability Chain (`leads.reachability`)**: Tracking `EXERCISES` edges plus 2-hop `CALLS_PROD` propagation across production code identifies `zero_exercise_tests`, `untested_prod_files`, and `uncalled_prod_symbols` without flagging internal helpers reached transitively.

## 3. Graph Schema (5 Nodes, 6 Typed Directed Edges)

### Nodes

| Node | Extracted Attributes |
|---|---|
| `Prod` | `file`, `module`, `name`, `kind` (`fn`/`type`), `pub`, `loc`, `calls` (internal prod calls for 2-hop propagation) |
| `Test` | `file`, `name`, `line`, `loc`, `has_loop` (loop or parameterized attribute), `verifications` (`state`, `interaction`), `calls`, `resources` |
| `Fixture` | `file`, `name`, `line`, `loc`, `control_flow`, `fixture_kind` (`data` if `control_flow < 3`, `logic` if `>= 3`), `is_method`, `used_outside_def` |
| `TestDouble` | Explicit interface/trait/base-class implementations (`interface`, `type`, `loc`, `control_flow`) and module-level mock targets (`vi.mock`, `jest.mock`, `patch`, etc.) |
| `Resource` | Statically observable non-hermetic touches: `sleep`, `wall_clock`, `unseeded_random`, `env_mutation`, `fixed_temp_path`, `hardcoded_port` |

### Edges

| Edge | Direction | Resolution Scope |
|---|---|---|
| `EXERCISES` | `Test → Prod` | Resolved within the same package manifest root via explicit imports, same-directory siblings, or unique package-local symbols |
| `CALLS_PROD` | `Prod → Prod` | 2-hop static call propagation across production symbols within the package manifest root |
| `USES_FIXTURE` | `Test → Fixture` | 1-hop resolution to local fixtures, same-directory sibling helpers, and repo-wide shared `test_helper` modules (tracks `shared_fixture_fan_in`) |
| `DOUBLES` | `Test → TestDouble → Prod` | Cross-file aggregation of duplicated interface/trait doubles and repeated module mock targets |
| `VERIFIES` | `Test → Assertion` | Direct assertions plus 1-hop delegated assertion helpers, split into `state` vs. `interaction` |
| `TOUCHES_RESOURCE` | `Test → Resource` | Comment-safe extraction excluding ephemeral `:0` ports and scoped test-env helpers (e.g. Go `t.Setenv`) |

## 4. Pure-Grammar Extraction & Stratified Baselines

Certify enforces four structural invariants to prevent overfitting and cross-language skew:

1. **Application-framework-agnostic structural classification.** Assertion (`VERIFIES`), mock/spy (`DOUBLES`), and stdlib resource (`TOUCHES_RESOURCE`) edges match standard 13-language test-runner and stdlib primitives (`assert`, `expect`, `toHaveBeenCalled`, `vi.mock`, `Mockito.verify`, `time.Sleep`, etc.). Structural classification never matches application, HTTP, or UI frameworks: fixtures are separated into `data` vs. `logic` solely by language control-flow keywords (`if`, `elif`, `for`, `while`, `loop`, `switch`, `match`, `select`, `catch`, `except`, `rescue`), and parameterized/table-driven tests are gated solely by grammar loops and parameterized test annotations (`has_loop`).
2. **Stratified `(language, kind)` normal baselines.** Distributions (`median`, `p90`) are computed per `(language, kind)` stratum (e.g., `go:test_file`, `rust:inline_tests`, `rust:test_file`, `typescript:test_file`), falling back to `language` (when `>= 5` files) and `repo` otherwise. All test files in a stratum contribute to fixture and double distributions (including `0`-valued files) so a single oversized local harness cannot hide behind its own percentile.
3. **Loop-aware size & verification gating.** Idiomatic table-driven tests (`has_loop = true`) are exempted from linear lines-per-assertion and normal size thresholds so adding cases to a clean table never triggers noise. Only extreme multi-assertion loop tests (`loc > max(p90 * 3, 250)` and `verifications > 10`) surface as size outliers.
4. **Manifest-isolated, comment-safe parsing.** Package roots (`Cargo.toml`, `go.mod`, `package.json`, `pyproject.toml`, `pom.xml`, etc.) isolate symbol resolution across monorepo crates and modules. A 13-language lexer strips comments and strings safely, skips braces inside parameter lists and return types, resolves generic calls (`fn<T>()`), excludes generated code, and distinguishes Go `*test` helper packages from production packages.

## 5. Static vs. Runtime vs. Auditor Boundaries

| Layer | Proven Deterministically | Explicitly Out of Scope |
|---|---|---|
| **Static Graph** (`certify footprint`) | Cross-file double duplication, fixture redeclaration, data vs. logic fixture weight, state vs. interaction ratio, resource touches, module fan-out, 2-hop static reachability | Dynamic dispatch / reflection / HTTP routing paths, concurrency races, semantic value of assertions |
| **Runtime Evidence** (`certify coverage` + test runner) | Exact executed lines, branches, and functions (zero per-file regression gate); race and order failures; wall-clock timing hotspots | Assertion quality on covered lines; redundant tests covering the same claim |
| **Isolated Auditor** (fresh read-only sub-agent) | Behavioral claim value, assertion strength against domain invariants, whether a shared fixture or double is proportional, and missing negative/error paths | Holding whole-repo cross-file topology or exact per-line coverage diffs in memory without deterministic artifacts |

**Whole-Scope Unsharded Two-Pass Audit & Completeness Gates (Preserving Big-Picture Visibility):**
- **Single whole-scope auditor (never sharded):** The entire requested scope (whole repository, suite, crate, or diff) is audited by **one** fresh read-only sub-agent—never partitioned into isolated shards and never partially deferred. Sharding destroys cross-file visibility: isolated workers cannot see unit-vs-integration behavioral overlap, differently-named cloned harnesses across suites, or repo-wide mock boilerplate, and tend to falsely dismiss systemic duplication as "benign local boilerplate."
- **Pass 1 (Unanchored Coverage, Code & Cross-File Sweep):** Passing `--coverage <artifact>` overlays exact runtime line, branch, and symbol coverage directly onto the `Prod` base layer in memory (never polluting `.certify/graph.json`), replacing static `untested_prod_files`/`uncalled_prod_symbols` with runtime-verified `uncovered_prod_files`/`uncovered_prod_symbols` across the entire scope with zero top-N truncation. The auditor inspects uncovered clusters and reads test files plus exercised production code directly—applying per-claim mutation checks (`prod_file:line → failing_assertion_line`) and checking cross-file behavioral/fixture duplication *before* triaging graph leads.
- **Pass 2 (Full Graph Signal Accounting):** The auditor evaluates every surfaced `signal_key` in `test_graph.leads` in full repository context (including `duplicate_interface_doubles`, `repeated_module_doubles`, `redeclared_fixtures`, `similar_fixtures`, `near_duplicate_tests`, `overlapping_prod_targets`, and `table_driven_candidates`), emitting verified `findings` or hash-pinned `dismissed_signals` into `.certify/graph.json` with 100% signal accounting.

**Where the graph adds lift — and where it does not:**
- **Adds measurable lift:** cross-file and repo-wide topology that an auditor reading a diff or subset cannot hold in context (duplicated mocks/helpers across packages, repeated module mocking across dozens of files, oversized local logic harnesses in large diffs, and untested files/symbols across multi-hundred-file repos).
- **Does not replace direct reading or runtime coverage:** on small single-package audits (e.g. <10 files) a fresh auditor reading every file directly achieves comparable recall; and static call reachability cannot detect missing error/validation branches inside already-called functions, which require runtime branch/line coverage (`certify coverage`).

**Leads guide; code decides.** Every lead emitted by `test_graph.leads` is directional and must be verified against the test file and its exercised production files before creating a finding.
