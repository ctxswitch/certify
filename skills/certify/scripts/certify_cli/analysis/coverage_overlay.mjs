/**
 * In-memory runtime coverage overlay for the Test Relationship Graph's Prod base layer.
 *
 * Accepts a plain normalized coverage report object `{ format, files }` (parsed by cli-coverage
 * in cli-entry so cli-analysis never imports cli-coverage) and attaches exact line/branch/symbol
 * coverage to Prod files, exercised file references, reachability leads, and audit shards.
 */

import path from "node:path";

function pct(hit, found) {
  if (!found || found <= 0) return null;
  return Number(((hit / found) * 100).toFixed(2));
}

function compactLineRanges(lineNumbers, maxRanges = 25) {
  if (!lineNumbers || lineNumbers.length === 0) return [];
  const sorted = [...new Set(lineNumbers)].sort((a, b) => a - b);
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? String(start) : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? String(start) : `${start}-${prev}`);
  return ranges.slice(0, maxRanges);
}

function buildCoverageIndex(coverageReport) {
  const rawFiles = coverageReport?.files && typeof coverageReport.files === "object" ? coverageReport.files : null;
  if (!rawFiles) return null;
  const entries = Object.entries(rawFiles).map(([k, v]) => [String(k).replace(/\\/g, "/"), v]);
  const exact = new Map(entries);
  return { format: coverageReport.format || "unknown", entries, exact };
}

function resolveCoverageEntry(relPath, covIdx, pkgRoots = []) {
  if (!covIdx) return null;
  const norm = String(relPath || "").replace(/\\/g, "/");
  if (covIdx.exact.has(norm)) return covIdx.exact.get(norm);

  const uniqueSuffix = (predicate) => {
    let match = null;
    let count = 0;
    for (const [ck, entry] of covIdx.entries) {
      if (predicate(ck)) {
        match = entry;
        count += 1;
        if (count > 1) return null;
      }
    }
    return count === 1 ? match : null;
  };

  // 1. Direct suffix match (e.g. `/abs/repo/crates/agent/src/lib.rs` or `src/foo.tsx` vs `ui/src/foo.tsx`)
  const direct = uniqueSuffix((ck) => norm.endsWith(`/${ck}`) || ck.endsWith(`/${norm}`));
  if (direct) return direct;

  // 2. Monorepo package-root match (e.g. Go coverprofile `github.com/org/cron/internal/config/config.go` vs `services/cron/internal/config/config.go`)
  let bestRoot = "";
  for (const r of pkgRoots || []) {
    if (r && norm.startsWith(r) && r.length > bestRoot.length) bestRoot = r;
  }
  if (bestRoot) {
    const subPath = norm.slice(bestRoot.length);
    const pkgBase = bestRoot.replace(/\/+$/, "").split("/").pop();
    if (pkgBase && subPath) {
      const byPkgBase = uniqueSuffix((ck) => ck === `${pkgBase}/${subPath}` || ck.endsWith(`/${pkgBase}/${subPath}`));
      if (byPkgBase) return byPkgBase;
    }
    if (subPath) {
      const bySub = uniqueSuffix((ck) => ck === subPath || ck.endsWith(`/${subPath}`));
      if (bySub) return bySub;
    }
  }
  return null;
}

/**
 * Compute runtime coverage overlay across scoped production files and their symbol spans.
 */
export function buildProdCoverageOverlay(coverageReport, graphFiles, scopedFiles, pkgRoots = []) {
  const covIdx = buildCoverageIndex(coverageReport);
  if (!covIdx) return null;

  const byProdFile = new Map();
  const uncoveredProdFiles = [];
  const uncoveredProdSymbols = [];

  let totalLinesFound = 0;
  let totalLinesHit = 0;
  let totalBranchesFound = 0;
  let totalBranchesHit = 0;
  let hasBranches = false;
  let filesMatched = 0;

  for (const rel of scopedFiles) {
    const node = graphFiles[rel];
    if (!node || node.generated || (node.kind !== "prod" && node.kind !== "inline_tests")) continue;
    const entry = resolveCoverageEntry(rel, covIdx, pkgRoots);
    if (!entry) continue;

    filesMatched += 1;
    const linesMap = entry.lines || {};
    const lineNums = Object.keys(linesMap)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);
    const uncoveredNums = lineNums.filter((ln) => (linesMap[ln] || 0) === 0);

    const linesFound = entry.lines_found ?? lineNums.length;
    const linesHit = entry.lines_hit ?? lineNums.length - uncoveredNums.length;
    const branchesFound = entry.branches_found ?? null;
    const branchesHit = entry.branches_hit ?? null;

    totalLinesFound += linesFound;
    totalLinesHit += linesHit;
    if (branchesFound !== null && branchesHit !== null) {
      hasBranches = true;
      totalBranchesFound += branchesFound;
      totalBranchesHit += branchesHit;
    }

    const fileCov = {
      lines_found: linesFound,
      lines_hit: linesHit,
      line_pct: pct(linesHit, linesFound),
      branches_found: branchesFound,
      branches_hit: branchesHit,
      branch_pct: branchesFound !== null ? pct(branchesHit, branchesFound) : null,
      uncovered_count: uncoveredNums.length,
      uncovered_lines: compactLineRanges(uncoveredNums),
    };
    byProdFile.set(rel, fileCov);

    const hasBranchGap = branchesFound !== null && branchesFound > 0 && branchesHit < branchesFound;
    if (uncoveredNums.length > 0 || hasBranchGap) {
      uncoveredProdFiles.push({
        signal_key: `uncovered_file:${rel}`,
        file: rel,
        language: node.language,
        module: node.module,
        prod_loc: node.prod_loc,
        ...fileCov,
      });
    }

    // Intersect coverage line map with each prod symbol's [line, end_line] span
    for (const sym of node.prod_symbols || []) {
      if (sym.kind !== "fn" || sym.name.length < 2) continue;
      if (sym.name === "main" || sym.name === "init") continue;
      const start = sym.line || 0;
      const end = sym.end_line || start + (sym.loc || 1) - 1;
      let symFound = 0;
      let symHit = 0;
      for (const ln of lineNums) {
        if (ln < start || ln > end) continue;
        symFound += 1;
        if ((linesMap[ln] || 0) > 0) symHit += 1;
      }
      if (symFound >= 2 && symHit === 0) {
        uncoveredProdSymbols.push({
          signal_key: `uncovered_sym:${rel}:${sym.name}`,
          file: rel,
          name: sym.name,
          line: start,
          end_line: end,
          loc: sym.loc,
          lines_found: symFound,
          lines_hit: 0,
        });
      }
    }
  }

  uncoveredProdFiles.sort((a, b) => b.uncovered_count - a.uncovered_count || (a.line_pct ?? 100) - (b.line_pct ?? 100) || a.file.localeCompare(b.file));
  uncoveredProdSymbols.sort((a, b) => b.lines_found - a.lines_found || a.file.localeCompare(b.file) || a.line - b.line);

  return {
    summary: {
      format: covIdx.format,
      files_matched: filesMatched,
      lines_found: totalLinesFound,
      lines_hit: totalLinesHit,
      line_pct: pct(totalLinesHit, totalLinesFound),
      branches_found: hasBranches ? totalBranchesFound : null,
      branches_hit: hasBranches ? totalBranchesHit : null,
      branch_pct: hasBranches ? pct(totalBranchesHit, totalBranchesFound) : null,
    },
    byProdFile,
    uncoveredProdFiles,
    uncoveredProdSymbols,
  };
}

/**
 * Attach shard-localized runtime coverage gaps (exercised prod files + unexercised directory orphans)
 * directly to each audit shard so no uncovered prod file is truncated out by repo-wide top-N caps.
 */
export function attachShardCoverage(auditShards, sortedTestFiles, overlay) {
  if (!overlay || auditShards.length === 0) return auditShards;

  const tfByFile = new Map(sortedTestFiles.map((tf) => [tf.file, tf]));
  const exercisedByAnyTest = new Set();
  for (const tf of sortedTestFiles) {
    for (const sf of tf.exercises?.files || []) exercisedByAnyTest.add(sf.file);
  }

  const uncovByFile = new Map(overlay.uncoveredProdFiles.map((u) => [u.file, u]));
  const uncovSymsByFile = new Map();
  for (const s of overlay.uncoveredProdSymbols) {
    const list = uncovSymsByFile.get(s.file) || [];
    list.push({ name: s.name, line: s.line, end_line: s.end_line, lines_found: s.lines_found });
    uncovSymsByFile.set(s.file, list);
  }

  // Track unexercised uncovered prod files so each orphan is assigned to its closest directory shard (or shard-1 fallback)
  const orphans = overlay.uncoveredProdFiles.filter((u) => !exercisedByAnyTest.has(u.file));
  const shardDirsList = auditShards.map((sh) => new Set(sh.files.map((f) => path.posix.dirname(f))));
  const orphansByShard = auditShards.map(() => []);

  for (const orph of orphans) {
    const oDir = path.posix.dirname(orph.file);
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < shardDirsList.length; i += 1) {
      for (const sd of shardDirsList[i]) {
        if (oDir === sd) {
          if (1000 > bestScore) {
            bestScore = 1000;
            bestIdx = i;
          }
        } else if (oDir.startsWith(`${sd}/`) || sd.startsWith(`${oDir}/`)) {
          const score = Math.min(oDir.length, sd.length);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }
      }
    }
    orphansByShard[bestIdx >= 0 ? bestIdx : 0].push({
      file: orph.file,
      line_pct: orph.line_pct,
      branch_pct: orph.branch_pct,
      uncovered_count: orph.uncovered_count,
      uncovered_lines: orph.uncovered_lines,
      uncovered_symbols: uncovSymsByFile.get(orph.file) || [],
    });
  }

  return auditShards.map((sh, idx) => {
    const exercisedProd = new Set();
    for (const f of sh.files) {
      const tf = tfByFile.get(f);
      for (const sf of tf?.exercises?.files || []) exercisedProd.add(sf.file);
    }
    const exercisedUncovered = [...exercisedProd]
      .filter((pf) => uncovByFile.has(pf))
      .map((pf) => {
        const u = uncovByFile.get(pf);
        return {
          file: pf,
          line_pct: u.line_pct,
          branch_pct: u.branch_pct,
          uncovered_count: u.uncovered_count,
          uncovered_lines: u.uncovered_lines,
          uncovered_symbols: uncovSymsByFile.get(pf) || [],
        };
      })
      .sort((a, b) => b.uncovered_count - a.uncovered_count || a.file.localeCompare(b.file));

    return {
      ...sh,
      coverage_gaps: {
        exercised_uncovered: exercisedUncovered,
        unexercised_prod_files: orphansByShard[idx],
      },
    };
  });
}
