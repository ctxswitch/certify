# Certify Harden

Eliminate nondeterminism—async race conditions, unordered collection or SQL assertions, unseeded randomness, clock/timezone drift, and arbitrary timing waits—so tests produce the exact same result across repeated stress runs under load.

**Hard boundaries:**
- Focused on deterministic execution (for shared state, leaked env/files/ports, external network calls, and test-order contamination, use [isolate.md](isolate.md)).
- Never mask flakiness by lengthening sleeps, wrapping tests in blanket retry loops, or loosening assertions.
- Never drop coverage (`certify coverage compare` must show `regressed: false`).
- Never edit production code (if a real production race condition or concurrency bug is exposed, log it as a production defect rather than hiding it in test workarounds).

## Step 1: Reproduce nondeterminism and capture baseline

Read `<skill-dir>/reference/test-anti-patterns.md`.

1. Reproduce empirically: run target tests repeatedly under concurrency (`go test -count=10 -race`, `cargo test -- --test-threads=8`, repeated loop runs) to observe intermittent failures directly.
2. Review open `reliability` ledger findings and `test_graph.leads.isolation_and_doubles.resource_exposures` (`sleep`, `wall_clock`, `unseeded_random`) from `<skill-dir>/scripts/certify footprint <target> --json` as directional starting leads, then inspect async coordination, collection/query ordering assertions, random generators, and clock/timer dependencies directly in the test code.
3. If `coverage_command` is configured and the baseline suite is deterministic enough to run green, capture the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.

## Step 2: Fix root causes of nondeterminism

Address each verified cause directly:
- **Async race conditions:** synchronize on explicit completion signals (channels, promises, barriers, flushed queues, or bounded condition polling with diagnostic timeouts) instead of assuming background work finishes before an assertion.
- **Unordered collection & query assertions:** compare sets/maps order-independently or sort outputs explicitly when the production contract does not guarantee iteration order (Go maps, hash sets, SQL queries without `ORDER BY`).
- **Unseeded randomness:** pass deterministic fixed seeds to random/property generators and log the seed on failure.
- **Clock, timezone, and arbitrary timing waits:** inject fixed clocks/timestamps, compare explicitly in UTC, and replace fixed `sleep()` / `setTimeout()` waits with deterministic synchronization or fake timers.

## Step 3: Stress-verify determinism and coverage

For each hardened batch:
1. Run the modified tests **repeatedly under load** (e.g. 5–10 consecutive runs, with race detector / parallel workers enabled when supported).
2. Run the canonical `coverage_command` and verify via `<skill-dir>/scripts/certify coverage compare` that `regressed: false`.

## Step 4: Close ledger and report

Confirm the diff touches only tests, helpers, and fixtures, close resolved `T<n>` ledger IDs, remove `.cache/certify/<session>/` if created, and report each hardened test, nondeterminism source fixed, and stress-run verification output.
