# Certify Isolate

Eliminate state, environment, and execution-order contamination so every test is self-contained and passes identically when run alone, in reversed or shuffled order, in parallel, or on a clean host.

**Hard boundaries:**
- Focused on state and environment isolation (for async races, unordered assertions, unseeded randomness, and timing/clock fragility, use [harden.md](harden.md)).
- Never fix parallel/order failures by disabling parallelism globally, serializing unrelated suites, or weakening assertions.
- Never drop coverage (`certify coverage compare` must show `regressed: false`).
- Never edit production code (log shared-state production bugs separately).

## Step 1: Reproduce isolation failures and capture baseline

Read `<skill-dir>/reference/test-anti-patterns.md`.

1. Reproduce empirically first: run target tests **individually** (single-test filter), in **shuffled/reversed order**, and under **parallel execution** to confirm order dependence or cross-test contamination.
2. Review open `reliability` ledger findings and `test_graph.leads.isolation_and_doubles.resource_exposures` (`env_mutation`, `fixed_temp_path`, `hardcoded_port`) from `<skill-dir>/scripts/certify footprint <target> --json` as directional starting leads, then inspect test setup/teardown directly for shared globals, uncleaned environment/filesystem mutations, fixed ports, or external host coupling.
3. If `coverage_command` is configured and the baseline suite is deterministic enough to run green, capture the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.

## Step 2: Fix root causes of contamination

Address each verified isolation leak directly:
- **Shared mutable state & order dependence:** replace shared singletons, module-level caches, static counters, and cross-test database rows with fresh per-test instances or transactional rollbacks so no test depends on another test having run first.
- **Environment & global teardown leaks:** restore mutated environment variables, working directories, loggers, and global hooks unconditionally in `finally` / `afterEach` / `t.Cleanup` / RAII drop guards.
- **Fixed paths & port collisions:** replace hardcoded `/tmp/...` paths and fixed ports (`:8080`) with unique per-test temp directories (`mkdtemp` / `TempDir`) cleaned on teardown and ephemeral ports (`:0`).
- **External host & network coupling:** replace live external URLs, DNS lookups, home-directory config reads, and OS-specific path assumptions with local loopback fakes or explicit fixtures.

## Step 3: Verify isolation, order independence, and coverage

For each isolated batch:
1. Run each modified test **alone** via single-test filter.
2. Run the suite under **shuffled order and parallel workers** (e.g. `go test -shuffle=on -parallel=8`, `pytest --random-order`, `cargo test -- --test-threads=8`).
3. Run the canonical `coverage_command` and verify via `<skill-dir>/scripts/certify coverage compare` that `regressed: false`.

## Step 4: Close ledger and report

Confirm the diff touches only tests, helpers, and fixtures, close resolved `T<n>` ledger IDs, remove `.cache/certify/<session>/` if created, and report each isolated test, root cause removed, and verification commands run.
