# Certify Stabilize

Eliminate flakiness, timing assumptions, shared mutable state, and execution-order dependence so tests pass reliably in isolation, in parallel, and under repeated runs.

**Hard boundaries:**
- Never mask flakiness by adding bigger sleeps, blanket retry wrappers, or weakening assertions.
- Never drop coverage (`certify coverage compare` must show `regressed: false`).
- Never edit production code (if a real production race condition or nondeterminism bug is discovered, log it as a production defect rather than hiding it in test retries).

## Step 1: Capture baseline and reproduce signals

Read `<skill-dir>/reference/test-anti-patterns.md`.

1. Run `<skill-dir>/scripts/certify footprint <target> --json` to locate flagged `reliability_signals` (sleep and wall-clock calls) alongside any `reliability` findings from `.certify/ledger.json`.
2. If `coverage_command` is configured, capture the baseline artifact to `.cache/certify/<session>/baseline-coverage.<ext>`.

## Step 2: Fix root causes of nondeterminism

Address each verified cause directly:
- **Real sleeps / timing waits:** replace `sleep()` / `setTimeout()` with explicit synchronization (channels, promises/events, fake/injected clocks, or short bounded condition polling with clear timeout diagnostics).
- **Wall-clock & timezone leaks:** pass deterministic fixed timestamps/clocks or compare explicitly in UTC rather than depending on system clock ticks or local timezone.
- **Hardcoded ports & temp paths:** bind ephemeral ports (`:0`) and unique per-test temp directories (`mkdtemp` / `TempDir`) cleaned up on teardown.
- **Shared mutable state & order dependence:** isolate per-test state, reset environment variables/globals in `afterEach`/RAII guards, and seed any property/random generators deterministically.

## Step 3: Stress-verify reliability and coverage

For each stabilized batch:
1. Run each modified test **in isolation** (single-test filter).
2. Run the target suite **repeatedly** (e.g. 5–10 consecutive runs, or with framework shuffle/parallel flags like `go test -count=5 -shuffle=on`, `pytest --random-order`, `cargo test -- --test-threads=8`).
3. Run the canonical `coverage_command` and verify via `<skill-dir>/scripts/certify coverage compare` that `regressed: false`.

## Step 4: Close ledger and report

Confirm the diff touches only tests and test helpers, close resolved `T<n>` ledger IDs, remove `.cache/certify/<session>/` if created, and report each stabilized test, root cause fixed, and stress-run verification output.
