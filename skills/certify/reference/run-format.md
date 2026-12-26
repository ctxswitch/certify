# Certify Run Format (Resumable Working Memory)

For multi-batch runs (`audit`, `prune`, `consolidate`, `tighten`, `isolate`, `harden`, `cover`) on medium or large suites, store working memory in `.cache/certify/<session>/` so long runs survive context compaction without losing claim mappings or coverage baselines.

Each session directory belongs to **one** run. Never overwrite or delete another session's directory. Delete `.cache/certify/<session>/` only after every closing check passes and the final user-facing report has been delivered.

## `run.md`

```markdown
# Certify run

## Scope
- Production scope:
- Test scope:
- Excluded:
- Starting source state (git rev + dirty files):

## Commands
- Canonical test:
- Canonical coverage:
- Coverage artifact & format:

## Baseline
- Suite result:
- Stored baseline coverage file: .cache/certify/<session>/baseline-coverage.<ext>
- Coverage summary (lines / branches / functions):
- Footprint (test files / inline-test files / cases / test LOC):

## Progress
- [ ] Baseline captured & stored
- [ ] Claim inventory complete
- [ ] Critical coverage gaps classified
- [ ] Batches verified with zero coverage regression
- [ ] Survivor audit complete
- [ ] Final suite, coverage, and diff audited
```

Copy the raw baseline coverage artifact into `.cache/certify/<session>/baseline-coverage.<ext>` so subsequent `<skill-dir>/scripts/certify coverage compare` runs always compare against the immutable baseline.

## `inventory.md`

One entry per independently meaningful test or parameterized case:

```markdown
## path/to/test.ext: test name or case
- Claim: <observable locally owned rule—not what function was called>
- Kind: behavior | boundary | none | unsettled
- Production path:
- Overlaps:
- Classification: keep | prune: redundant | prune: pedantic | prune: dependency | consolidate | tighten: weak | tighten: coupled | isolate | harden | unsettled
- Evidence:
- Survivor: <required for redundant/consolidated entries>
- Batch:
```

Mark an entry `unsettled` whenever its distinct claim cannot be established—never delete an `unsettled` test.

## `gaps.md`

One entry per coherent cluster of uncovered production locations (record rejected clusters too so resumed runs don't re-evaluate them):

```markdown
## path/to/source.ext: lines — owned behavior
- Coverage evidence:
- Behavior at risk:
- Consequence:
- Stable interface:
- Classification: cover | not critical | not locally owned | untestable design | unsettled
- Suggested scenario:
- Observable assertion:
- Expected coverage delta: <named file + lines/branches/functions>
```

## `changes.md`

One entry per verified edit batch:

```markdown
## Batch N — <owned behavior>
- Inventory / ledger entries:
- Survivor or updated test:
- Removed / merged / changed:
- Focused test result:
- Coverage compare result (`certify coverage compare`): OK | REGRESSED
- Footprint delta:
- Decision: accepted | revised | reverted
```
