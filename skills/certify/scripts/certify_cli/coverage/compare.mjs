/**
 * Deterministic fine-grained coverage comparison (strict non-regression gate + gap cluster locator).
 * Never averages away a coverage loss in one file or metric with a gain elsewhere.
 */

function pct(hit, found) {
  if (found == null || found === 0) return null;
  return Number(((hit / found) * 100).toFixed(2));
}

export function summarizeCoverage(report) {
  let linesFound = 0;
  let linesHit = 0;
  let branchesFound = 0;
  let branchesHit = 0;
  let hasBranches = false;
  let funcsFound = 0;
  let funcsHit = 0;
  let hasFuncs = false;

  for (const f of Object.values(report.files || {})) {
    linesFound += f.lines_found || 0;
    linesHit += f.lines_hit || 0;
    if (f.branches_found != null) {
      hasBranches = true;
      branchesFound += f.branches_found;
      branchesHit += f.branches_hit || 0;
    }
    if (f.functions_found != null) {
      hasFuncs = true;
      funcsFound += f.functions_found;
      funcsHit += f.functions_hit || 0;
    }
  }

  return {
    format: report.format,
    files_measured: Object.keys(report.files || {}).length,
    lines: { hit: linesHit, found: linesFound, pct: pct(linesHit, linesFound) },
    branches: hasBranches
      ? { hit: branchesHit, found: branchesFound, pct: pct(branchesHit, branchesFound) }
      : null,
    functions: hasFuncs
      ? { hit: funcsHit, found: funcsFound, pct: pct(funcsHit, funcsFound) }
      : null,
  };
}

function groupConsecutiveLines(lineNumbers) {
  if (!lineNumbers.length) return [];
  const sorted = [...lineNumbers].sort((a, b) => a - b);
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges;
}

export function filterCoverageReport(report, filterFile) {
  if (!filterFile) return report;
  const filtered = {};
  for (const [file, entry] of Object.entries(report.files || {})) {
    if (filterFile(file)) filtered[file] = entry;
  }
  return { ...report, files: filtered };
}

export function uncoveredClusters(report, { maxFiles = 50, filterFile = null } = {}) {
  const target = filterCoverageReport(report, filterFile);
  const clusters = [];
  for (const [file, entry] of Object.entries(target.files || {}).sort()) {
    const uncovered = Object.entries(entry.lines || {})
      .filter(([, hits]) => hits === 0)
      .map(([ln]) => Number(ln));
    if (uncovered.length === 0 && (entry.lines_found || 0) === (entry.lines_hit || 0)) continue;
    clusters.push({
      file,
      lines_hit: entry.lines_hit,
      lines_found: entry.lines_found,
      line_pct: pct(entry.lines_hit, entry.lines_found),
      branch_pct: pct(entry.branches_hit, entry.branches_found),
      uncovered_line_count: uncovered.length || Math.max(0, (entry.lines_found || 0) - (entry.lines_hit || 0)),
      uncovered_ranges: groupConsecutiveLines(uncovered),
    });
  }
  clusters.sort((a, b) => b.uncovered_line_count - a.uncovered_line_count);
  return clusters.slice(0, maxFiles);
}

export function compareCoverage(baseline, current, { filterFile = null } = {}) {
  const base = filterCoverageReport(baseline, filterFile);
  const curr = filterCoverageReport(current, filterFile);
  const regressions = [];
  const gains = [];
  const allFiles = new Set([
    ...Object.keys(base.files || {}),
    ...Object.keys(curr.files || {}),
  ]);

  for (const file of [...allFiles].sort()) {
    const b = base.files?.[file] || null;
    const c = curr.files?.[file] || null;

    if (b && !c && (b.lines_hit > 0 || (b.branches_hit || 0) > 0 || (b.functions_hit || 0) > 0)) {
      regressions.push({
        file,
        metric: "file_missing",
        baseline: b.lines_hit,
        current: 0,
        lost_lines: Object.entries(b.lines || {})
          .filter(([, h]) => h > 0)
          .map(([ln]) => Number(ln)),
      });
      continue;
    }

    if (!b && c && c.lines_hit > 0) {
      gains.push({
        file,
        metric: "lines",
        baseline: 0,
        current: c.lines_hit,
        newly_covered_lines: Object.entries(c.lines || {})
          .filter(([, h]) => h > 0)
          .map(([ln]) => Number(ln)),
      });
      continue;
    }

    if (!b || !c) continue;

    // Exact covered-line diff (catches swaps where file total stayed flat while a covered line became uncovered)
    const lostLines = [];
    const gainedLines = [];
    const lineNums = new Set([
      ...Object.keys(b.lines || {}),
      ...Object.keys(c.lines || {}),
    ]);
    for (const ln of lineNums) {
      const bHit = (b.lines?.[ln] || 0) > 0;
      const cHit = (c.lines?.[ln] || 0) > 0;
      if (bHit && !cHit) lostLines.push(Number(ln));
      if (!bHit && cHit) gainedLines.push(Number(ln));
    }

    if (lostLines.length > 0 || c.lines_hit < b.lines_hit) {
      regressions.push({
        file,
        metric: "lines",
        baseline: b.lines_hit,
        current: c.lines_hit,
        lost_lines: lostLines.sort((a, b2) => a - b2),
        lost_ranges: groupConsecutiveLines(lostLines),
      });
    } else if (gainedLines.length > 0 || c.lines_hit > b.lines_hit) {
      gains.push({
        file,
        metric: "lines",
        baseline: b.lines_hit,
        current: c.lines_hit,
        newly_covered_lines: gainedLines.sort((a, b2) => a - b2),
        gained_ranges: groupConsecutiveLines(gainedLines),
      });
    }

    if (b.branches_hit != null && c.branches_hit != null) {
      if (c.branches_hit < b.branches_hit) {
        regressions.push({
          file,
          metric: "branches",
          baseline: b.branches_hit,
          current: c.branches_hit,
        });
      } else if (c.branches_hit > b.branches_hit) {
        gains.push({
          file,
          metric: "branches",
          baseline: b.branches_hit,
          current: c.branches_hit,
        });
      }
    }

    if (b.functions_hit != null && c.functions_hit != null) {
      if (c.functions_hit < b.functions_hit) {
        regressions.push({
          file,
          metric: "functions",
          baseline: b.functions_hit,
          current: c.functions_hit,
        });
      } else if (c.functions_hit > b.functions_hit) {
        gains.push({
          file,
          metric: "functions",
          baseline: b.functions_hit,
          current: c.functions_hit,
        });
      }
    }
  }

  return {
    regressed: regressions.length > 0,
    regressions,
    gains,
    baseline_summary: summarizeCoverage(base),
    current_summary: summarizeCoverage(curr),
  };
}
