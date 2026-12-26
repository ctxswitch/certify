/**
 * Zero-dependency coverage report parsers for LCOV, Go coverprofile, Cobertura/JaCoCo XML,
 * Istanbul/V8 JSON, and LLVM-cov JSON.
 *
 * Normalized shape:
 * {
 *   format: string,
 *   files: {
 *     [relPath]: {
 *       lines: { [lineNumber]: hits },
 *       lines_found: number,
 *       lines_hit: number,
 *       branches_found: number | null,
 *       branches_hit: number | null,
 *       functions_found: number | null,
 *       functions_hit: number | null,
 *     }
 *   }
 * }
 */

import fs from "node:fs";
import path from "node:path";
import { normalizeRelPath } from "../core/config.mjs";

function relativize(rawPath, repoRoot) {
  let clean = String(rawPath || "").replace(/\\/g, "/").trim();
  if (repoRoot) {
    const normRoot = path.resolve(repoRoot).replace(/\\/g, "/").replace(/\/+$/, "");
    if (clean.startsWith(`${normRoot}/`)) {
      clean = clean.slice(normRoot.length + 1);
    }
  }
  return normalizeRelPath(clean);
}

function finalizeFileEntry(entry) {
  const lineKeys = Object.keys(entry.lines);
  if (lineKeys.length > 0) {
    entry.lines_found = lineKeys.length;
    entry.lines_hit = lineKeys.filter((k) => entry.lines[k] > 0).length;
  }
  return entry;
}

function emptyFileEntry() {
  return {
    lines: {},
    lines_found: 0,
    lines_hit: 0,
    branches_found: null,
    branches_hit: null,
    functions_found: null,
    functions_hit: null,
  };
}

export function parseLcov(text, repoRoot) {
  const files = {};
  let curPath = null;
  let cur = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      curPath = relativize(line.slice(3), repoRoot);
      cur = files[curPath] || emptyFileEntry();
      files[curPath] = cur;
    } else if (!cur) {
      continue;
    } else if (line.startsWith("DA:")) {
      const parts = line.slice(3).split(",");
      const ln = Number(parts[0]);
      const hits = Number(parts[1] || 0);
      if (Number.isFinite(ln) && ln > 0) {
        cur.lines[ln] = (cur.lines[ln] || 0) + (Number.isFinite(hits) ? hits : 0);
      }
    } else if (line.startsWith("BRF:")) {
      cur.branches_found = (cur.branches_found || 0) + Number(line.slice(4));
    } else if (line.startsWith("BRH:")) {
      cur.branches_hit = (cur.branches_hit || 0) + Number(line.slice(4));
    } else if (line.startsWith("FNF:")) {
      cur.functions_found = (cur.functions_found || 0) + Number(line.slice(4));
    } else if (line.startsWith("FNH:")) {
      cur.functions_hit = (cur.functions_hit || 0) + Number(line.slice(4));
    } else if (line === "end_of_record") {
      finalizeFileEntry(cur);
      curPath = null;
      cur = null;
    }
  }
  for (const entry of Object.values(files)) finalizeFileEntry(entry);
  return { format: "lcov", files };
}

function readGoModulePrefix(repoRoot) {
  if (!repoRoot) return null;
  const goMod = path.join(repoRoot, "go.mod");
  if (!fs.existsSync(goMod)) return null;
  try {
    const m = fs.readFileSync(goMod, "utf8").match(/^\s*module\s+(\S+)/m);
    return m ? `${m[1].replace(/\/+$/, "")}/` : null;
  } catch {
    return null;
  }
}

export function parseGoCover(text, repoRoot) {
  const files = {};
  const goModPrefix = readGoModulePrefix(repoRoot);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("mode:")) continue;
    const match = line.match(/^(.+):(\d+)\.\d+,(\d+)\.\d+\s+(\d+)\s+(\d+)$/);
    if (!match) continue;
    let rawFile = match[1];
    if (goModPrefix && rawFile.startsWith(goModPrefix)) {
      rawFile = rawFile.slice(goModPrefix.length);
    }
    const file = relativize(rawFile, repoRoot);
    const startLine = Number(match[2]);
    const endLine = Number(match[3]);
    const count = Number(match[5]);
    const entry = (files[file] ??= emptyFileEntry());
    for (let ln = startLine; ln <= endLine; ln += 1) {
      entry.lines[ln] = Math.max(entry.lines[ln] || 0, count);
    }
  }
  for (const entry of Object.values(files)) finalizeFileEntry(entry);
  return { format: "gocover", files };
}

export function parseCoberturaXml(text, repoRoot) {
  const files = {};
  const classRe = /<class\b[^>]*filename="([^"]+)"[^>]*>([\s\S]*?)<\/class>/g;
  let match;
  while ((match = classRe.exec(text)) !== null) {
    const file = relativize(match[1], repoRoot);
    const body = match[2].replace(/<methods\b[^>]*>[\s\S]*?<\/methods>/g, "");
    const entry = (files[file] ??= emptyFileEntry());
    let brFound = 0;
    let brHit = 0;
    let sawBranch = false;

    const lineRe = /<line\b([^>]+)\/?>/g;
    let lm;
    while ((lm = lineRe.exec(body)) !== null) {
      const attrs = lm[1];
      const numM = attrs.match(/\bnumber="(\d+)"/);
      const hitM = attrs.match(/\bhits="(\d+)"/);
      if (numM) {
        const ln = Number(numM[1]);
        const hits = hitM ? Number(hitM[1]) : 0;
        entry.lines[ln] = Math.max(entry.lines[ln] || 0, hits);
      }
      const condM = attrs.match(/condition-coverage="[^"]*\((\d+)\/(\d+)\)"/);
      if (condM) {
        sawBranch = true;
        brHit += Number(condM[1]);
        brFound += Number(condM[2]);
      }
    }
    if (sawBranch) {
      entry.branches_found = (entry.branches_found || 0) + brFound;
      entry.branches_hit = (entry.branches_hit || 0) + brHit;
    }
    finalizeFileEntry(entry);
  }
  return { format: "cobertura", files };
}

export function parseJacocoXml(text, repoRoot) {
  const files = {};
  const pkgRe = /<package\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/package>/g;
  let pm;
  while ((pm = pkgRe.exec(text)) !== null) {
    const pkgPrefix = pm[1] ? `${pm[1].replace(/\/+$/, "")}/` : "";
    const sfRe = /<sourcefile\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/sourcefile>/g;
    let sm;
    while ((sm = sfRe.exec(pm[2])) !== null) {
      const file = relativize(`${pkgPrefix}${sm[1]}`, repoRoot);
      const entry = (files[file] ??= emptyFileEntry());
      let brFound = 0;
      let brHit = 0;
      let sawBranch = false;

      const lineRe = /<line\b([^>]+)\/?>/g;
      let lm;
      while ((lm = lineRe.exec(sm[2])) !== null) {
        const attrs = lm[1];
        const nrM = attrs.match(/\bnr="(\d+)"/);
        const ciM = attrs.match(/\bci="(\d+)"/);
        const cbM = attrs.match(/\bcb="(\d+)"/);
        const mbM = attrs.match(/\bmb="(\d+)"/);
        if (nrM) {
          const ln = Number(nrM[1]);
          const hits = ciM && Number(ciM[1]) > 0 ? Number(ciM[1]) : 0;
          entry.lines[ln] = Math.max(entry.lines[ln] || 0, hits);
        }
        const cb = cbM ? Number(cbM[1]) : 0;
        const mb = mbM ? Number(mbM[1]) : 0;
        if (cb + mb > 0) {
          sawBranch = true;
          brHit += cb;
          brFound += cb + mb;
        }
      }
      if (sawBranch) {
        entry.branches_found = (entry.branches_found || 0) + brFound;
        entry.branches_hit = (entry.branches_hit || 0) + brHit;
      }
      finalizeFileEntry(entry);
    }
  }
  return { format: "jacoco", files };
}

export function parseCloverXml(text, repoRoot) {
  const files = {};
  const fileRe = /<file\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/file>/g;
  let fm;
  while ((fm = fileRe.exec(text)) !== null) {
    const file = relativize(fm[1], repoRoot);
    const entry = (files[file] ??= emptyFileEntry());
    const lineRe = /<line\b([^>]+)\/?>/g;
    let lm;
    while ((lm = lineRe.exec(fm[2])) !== null) {
      const attrs = lm[1];
      const numM = attrs.match(/\bnum="(\d+)"/);
      const countM = attrs.match(/\bcount="(\d+)"/);
      if (numM) {
        const ln = Number(numM[1]);
        const hits = countM ? Number(countM[1]) : 0;
        entry.lines[ln] = Math.max(entry.lines[ln] || 0, hits);
      }
    }
    finalizeFileEntry(entry);
  }
  return { format: "clover", files };
}

function parseXmlCoverage(text, repoRoot) {
  if (/<sourcefile\b/.test(text) && /<report\b/.test(text)) return parseJacocoXml(text, repoRoot);
  if (/<file\b[^>]*name=/.test(text) && /<line\b[^>]*\bnum=/.test(text)) return parseCloverXml(text, repoRoot);
  return parseCoberturaXml(text, repoRoot);
}

export function parseJsonCoverage(rawText, repoRoot) {
  const data = JSON.parse(rawText);
  const files = {};

  // LLVM-cov JSON export: { data: [ { files: [ { filename, summary, segments } ] } ] }
  if (Array.isArray(data?.data) && Array.isArray(data.data[0]?.files)) {
    for (const block of data.data) {
      for (const f of block.files || []) {
        const rel = relativize(f.filename, repoRoot);
        const entry = emptyFileEntry();
        const summary = f.summary || {};
        entry.lines_found = Number(summary.lines?.count ?? 0);
        entry.lines_hit = Number(summary.lines?.covered ?? 0);
        if (summary.branches) {
          entry.branches_found = Number(summary.branches.count ?? 0);
          entry.branches_hit = Number(summary.branches.covered ?? 0);
        }
        if (summary.functions) {
          entry.functions_found = Number(summary.functions.count ?? 0);
          entry.functions_hit = Number(summary.functions.covered ?? 0);
        }
        for (const seg of f.segments || []) {
          // LLVM segment: [line, col, count, hasCount, isRegionEntry, ...]
          if (seg[3]) {
            const ln = Number(seg[0]);
            const hits = Number(seg[2]);
            if (Number.isFinite(ln) && ln > 0) {
              entry.lines[ln] = Math.max(entry.lines[ln] || 0, hits);
            }
          }
        }
        files[rel] = entry;
      }
    }
    return { format: "llvm-cov-json", files };
  }

  // Istanbul / V8 coverage-summary.json: { total: {...}, "<file>": { lines: { total, covered }, ... } }
  const firstKey = Object.keys(data).find((k) => k !== "total");
  if (firstKey && data[firstKey]?.lines && typeof data[firstKey].lines.total === "number") {
    for (const [k, v] of Object.entries(data)) {
      if (k === "total" || !v?.lines) continue;
      const rel = relativize(k, repoRoot);
      files[rel] = {
        lines: {},
        lines_found: Number(v.lines.total ?? 0),
        lines_hit: Number(v.lines.covered ?? 0),
        branches_found: v.branches ? Number(v.branches.total ?? 0) : null,
        branches_hit: v.branches ? Number(v.branches.covered ?? 0) : null,
        functions_found: v.functions ? Number(v.functions.total ?? 0) : null,
        functions_hit: v.functions ? Number(v.functions.covered ?? 0) : null,
      };
    }
    return { format: "istanbul-summary", files };
  }

  // Istanbul coverage-final.json: { "<file>": { statementMap, s, fnMap, f, branchMap, b } }
  for (const [k, v] of Object.entries(data)) {
    if (!v || !v.statementMap || !v.s) continue;
    const rel = relativize(v.path || k, repoRoot);
    const entry = emptyFileEntry();
    for (const [sid, loc] of Object.entries(v.statementMap)) {
      const ln = Number(loc?.start?.line);
      const hits = Number(v.s[sid] || 0);
      if (Number.isFinite(ln) && ln > 0) {
        entry.lines[ln] = Math.max(entry.lines[ln] || 0, hits);
      }
    }
    if (v.f) {
      const vals = Object.values(v.f);
      entry.functions_found = vals.length;
      entry.functions_hit = vals.filter((n) => Number(n) > 0).length;
    }
    if (v.b) {
      let bf = 0;
      let bh = 0;
      for (const arr of Object.values(v.b)) {
        for (const n of arr || []) {
          bf += 1;
          if (Number(n) > 0) bh += 1;
        }
      }
      entry.branches_found = bf;
      entry.branches_hit = bh;
    }
    files[rel] = finalizeFileEntry(entry);
  }
  return { format: "istanbul-final", files };
}

export function parseCoverageFile(filePath, { format = "auto", repoRoot = null } = {}) {
  const abs = path.resolve(filePath);
  const text = fs.readFileSync(abs, "utf8");
  const hint = String(format || "auto").toLowerCase();

  let parsed = null;
  if (hint === "lcov") parsed = parseLcov(text, repoRoot);
  else if (hint === "gocover") parsed = parseGoCover(text, repoRoot);
  else if (hint === "cobertura") parsed = parseCoberturaXml(text, repoRoot);
  else if (hint === "jacoco") parsed = parseJacocoXml(text, repoRoot);
  else if (hint === "clover") parsed = parseCloverXml(text, repoRoot);
  else if (hint === "json" || hint === "istanbul" || hint === "llvm-cov-json") {
    parsed = parseJsonCoverage(text, repoRoot);
  } else {
    const trimmed = text.trimStart();
    if (trimmed.startsWith("{")) parsed = parseJsonCoverage(text, repoRoot);
    else if (trimmed.startsWith("<")) parsed = parseXmlCoverage(text, repoRoot);
    else if (trimmed.startsWith("mode:")) parsed = parseGoCover(text, repoRoot);
    else if (trimmed.includes("SF:") && trimmed.includes("end_of_record")) parsed = parseLcov(text, repoRoot);
    else throw new Error(`Unrecognized coverage report format in ${filePath}`);
  }

  if (!parsed || Object.keys(parsed.files || {}).length === 0) {
    throw new Error(`No measured coverage entries found in ${filePath} (format=${parsed?.format || hint})`);
  }
  return parsed;
}
