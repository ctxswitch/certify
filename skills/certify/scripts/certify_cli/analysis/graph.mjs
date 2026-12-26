/**
 * Incremental 13-language Test Relationship Graph builder and relationship projector.
 *
 * Models test_cases, local & shared helpers, mocked interface implementations, and
 * production symbols/modules with directed calls/uses/implements edges so the auditor
 * evaluates actual relationships instead of guessing from flat file lists.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadGraph, saveGraph } from "../core/graph_store.mjs";
import { isTestFilePath, isTestHelperPath, languageForFile, splitInlineTests, walkRepoFiles } from "./files.mjs";
import {
  extractInterfaceImpls,
  extractModuleImports,
  extractSpannedSymbols,
  extractTestCasesWithCalls,
} from "./graph_extract.mjs";

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function countNonEmptyLines(text) {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length > 0) n += 1;
  }
  return n;
}

export function moduleKeyForProdFile(relPath, language) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  if (language === "rust") {
    const crateM = norm.match(/^crates\/([^/]+)\/src\/(.+)$/);
    if (crateM) {
      const rest = crateM[2].replace(/\.rs$/, "");
      const seg = rest.split("/")[0];
      return seg === "lib" || seg === "main" ? crateM[1] : `${crateM[1]}::${seg}`;
    }
    const srcM = norm.match(/^src\/(.+)$/);
    if (srcM) {
      const seg = srcM[1].replace(/\.rs$/, "").split("/")[0];
      return seg === "lib" || seg === "main" ? "crate" : `crate::${seg}`;
    }
  }
  const stripped = norm
    .replace(/^(?:[^/]+\/)?src\/main\/(?:java|kotlin)\//, "")
    .replace(/^Sources\//, "")
    .replace(/^(?:[^/]+\/)?src\//, "")
    .replace(/\.[^.]+$/, "");
  const parts = stripped.split("/").filter(Boolean);
  if (parts.length <= 2) return parts.join("/") || norm;
  return parts.slice(0, 2).join("/");
}

function packageRootForFile(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  const m = norm.match(/^((?:crates|packages|apps|services)\/[^/]+)\//);
  if (m) return `${m[1]}/`;
  return "";
}

function extractFileNode(cfg, relPath) {
  const language = languageForFile(relPath);
  if (!language) return null;
  const abs = path.join(cfg.repoRoot, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;

  const text = fs.readFileSync(abs, "utf8");
  const hash = sha256(text);
  const pathIsTest = isTestFilePath(relPath, cfg);
  const pathIsHelper = isTestHelperPath(relPath, cfg);

  let kind = "prod";
  let prodText = text;
  let testText = "";

  if (pathIsHelper) {
    const cases = extractTestCasesWithCalls(text, language);
    if (
      pathIsTest &&
      cases.length > 0 &&
      !/(?:^|\/)(?:test_utils|test-utils|testutils|testutil|__mocks__)\//.test(relPath.toLowerCase())
    ) {
      kind = "test_file";
      prodText = "";
      testText = text;
    } else {
      kind = "test_helper";
      prodText = "";
      testText = text;
    }
  } else if (pathIsTest) {
    kind = "test_file";
    prodText = "";
    testText = text;
  } else if (language === "rust" || language === "zig") {
    const split = splitInlineTests(text, language);
    if (split.testText) {
      kind = "inline_tests";
      prodText = split.prodText;
      testText = split.testText;
    }
  }

  const imports = extractModuleImports(text, language);
  const prodSymbols = prodText ? extractSpannedSymbols(prodText, language) : [];
  const testCases = testText && kind !== "test_helper" ? extractTestCasesWithCalls(testText, language) : [];
  const interfaceImpls = testText ? extractInterfaceImpls(testText, language) : [];
  const skipRanges = [
    ...testCases.map((tc) => ({ start: tc.line, end: tc.end_line })),
    ...interfaceImpls.map((im) => ({ start: im.line, end: im.end_line })),
  ];
  const helpers = testText ? extractSpannedSymbols(testText, language, { skipLineRanges: skipRanges }) : [];

  return {
    hash,
    language,
    kind,
    module: prodText || kind === "test_helper" ? moduleKeyForProdFile(relPath, language) : "",
    prod_loc: prodText ? countNonEmptyLines(prodText) : 0,
    test_loc: testText ? countNonEmptyLines(testText) : 0,
    imports,
    prod_symbols: prodSymbols.map((s) => ({
      name: s.name,
      kind: s.kind,
      pub: s.pub,
      line: s.line,
      loc: s.loc,
    })),
    test_cases: testCases,
    helpers: helpers.map((h) => ({
      name: h.name,
      kind: h.kind,
      line: h.line,
      end_line: h.end_line,
      loc: h.loc,
      calls: h.calls,
    })),
    interface_impls: interfaceImpls,
  };
}

/**
 * Incrementally build or refresh the repo-wide Test Graph using per-file SHA-256 hashes.
 */
export function buildOrUpdateTestGraph(cfg, { persist = false } = {}) {
  const cached = loadGraph(cfg);
  const cachedFiles = cached?.files || {};
  const repoFiles = walkRepoFiles(cfg);
  const files = {};
  let reparsed = 0;

  for (const rel of repoFiles) {
    const abs = path.join(cfg.repoRoot, rel);
    let raw;
    try {
      raw = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const hash = sha256(raw);
    if (cachedFiles[rel] && cachedFiles[rel].hash === hash) {
      files[rel] = cachedFiles[rel];
    } else {
      const node = extractFileNode(cfg, rel);
      if (node) {
        files[rel] = node;
        reparsed += 1;
      }
    }
  }

  const graph = {
    files,
    stats: {
      files_indexed: Object.keys(files).length,
      reparsed,
    },
  };

  if (persist) {
    saveGraph(cfg, graph);
  }

  return graph;
}

function importMatchesProdFile(imp, prodFile, prodModule, language) {
  if (!imp) return false;
  if (language === "rust") {
    if (imp === prodModule) return true;
    const impParts = imp.split("::");
    const modParts = prodModule.split("::");
    if (impParts[0] === modParts[0] && impParts[1] && impParts[1] === modParts[1]) return true;
    return false;
  }
  const cleanImp = imp.replace(/^@\/|^~\//, "").replace(/^\.+\//, "").replace(/\.[^.]+$/, "");
  const cleanFile = prodFile.replace(/\.[^.]+$/, "");
  return cleanFile.endsWith(`/${cleanImp}`) || cleanFile === cleanImp || cleanFile.includes(`/${cleanImp}/`);
}

function buildIndices(files) {
  const prodByName = new Map();
  const sharedHelpersByName = new Map();
  const implsByInterface = new Map();
  const knownProdModules = new Set();

  for (const [rel, node] of Object.entries(files)) {
    if ((node.kind === "prod" || node.kind === "inline_tests") && node.module) {
      knownProdModules.add(node.module);
    }
    for (const sym of node.prod_symbols || []) {
      const list = prodByName.get(sym.name) || [];
      list.push({ file: rel, module: node.module, language: node.language, ...sym });
      prodByName.set(sym.name, list);
    }
    if (node.kind === "test_helper") {
      for (const h of node.helpers || []) {
        const list = sharedHelpersByName.get(h.name) || [];
        list.push({ file: rel, module: node.module, language: node.language, ...h });
        sharedHelpersByName.set(h.name, list);
      }
    }
    if (node.kind === "test_file" || node.kind === "inline_tests" || node.kind === "test_helper") {
      for (const im of node.interface_impls || []) {
        const list = implsByInterface.get(im.interface) || [];
        list.push({ file: rel, language: node.language, kind: node.kind, ...im });
        implsByInterface.set(im.interface, list);
      }
    }
  }

  return { prodByName, sharedHelpersByName, implsByInterface, knownProdModules };
}

function resolveSharedHelper(callToken, testFile, testNode, sharedHelpersByName) {
  const bare = callToken.includes("::") ? callToken.split("::").pop() : callToken;
  const cands = (sharedHelpersByName.get(bare) || []).filter((s) => s.language === testNode.language);
  if (cands.length === 0) return null;

  // 1. Imported helper module/file match
  const imported = cands.filter((s) =>
    (testNode.imports || []).some((imp) => importMatchesProdFile(imp, s.file, s.module, testNode.language)),
  );
  if (imported.length > 0) return imported[0];

  // 2. Same package/crate helper match
  const pkgRoot = packageRootForFile(testFile);
  if (pkgRoot) {
    const samePkg = cands.filter((s) => s.file.startsWith(pkgRoot));
    if (samePkg.length > 0) return samePkg[0];
    return null;
  }

  // 3. Single-package repo fallback
  return cands[0];
}

function resolveProdTarget(callToken, testFile, testNode, prodByName) {
  const bare = callToken.includes("::") ? callToken.split("::").pop() : callToken;
  const cands = (prodByName.get(bare) || []).filter((c) => c.language === testNode.language);
  if (cands.length === 0) return null;

  // 1. Same file (inline_tests calling prod functions in the same file)
  const sameFile = cands.find((c) => c.file === testFile);
  if (sameFile) return sameFile;

  // 2. Imported module match
  const imported = cands.filter((c) =>
    (testNode.imports || []).some((imp) => importMatchesProdFile(imp, c.file, c.module, testNode.language)),
  );
  if (imported.length === 1) return imported[0];
  if (imported.length > 1) {
    if (callToken.includes("::")) {
      const qual = callToken.split("::")[0];
      const byQual = imported.find((c) => c.file.includes(`/${qual.toLowerCase()}`) || c.module.endsWith(qual));
      if (byQual) return byQual;
    }
    return imported[0];
  }

  // 3. Same crate/package match (in multi-package repos, never jump across unrelated crates without an import)
  const pkgRoot = packageRootForFile(testFile);
  if (pkgRoot) {
    const samePkg = cands.filter((c) => c.file.startsWith(pkgRoot));
    if (samePkg.length === 1) return samePkg[0];
    return null;
  }

  // 4. Single-package repo unique symbol match (length >= 5 to avoid noisy short names)
  if (cands.length === 1 && bare.length >= 5 && !packageRootForFile(cands[0].file)) return cands[0];

  return null;
}

/**
 * Compute structured relationship projections for the scoped files (while preserving
 * repo-wide cross-references for duplicate mock interfaces and uncalled prod symbols).
 */
export function projectTestGraph(graph, scopedFiles) {
  const files = graph.files || {};
  const scopedSet = new Set(scopedFiles);
  const { prodByName, sharedHelpersByName, implsByInterface, knownProdModules } = buildIndices(files);

  const calledProdKeysRepo = new Set();
  const testFileReports = [];
  const allScopedTests = [];
  const multiModuleTests = [];
  const zeroAssertionTests = [];

  let totalTestCases = 0;
  let totalHelpers = 0;
  let totalProdSymbols = 0;
  let totalEdges = 0;

  for (const [rel, node] of Object.entries(files)) {
    totalProdSymbols += (node.prod_symbols || []).length;
    totalHelpers += (node.helpers || []).length;
    if (node.kind !== "test_file" && node.kind !== "inline_tests") continue;

    const isScoped = scopedSet.has(rel);
    const localHelperByName = new Map();
    for (const h of node.helpers || []) {
      if (!localHelperByName.has(h.name) || h.loc > localHelperByName.get(h.name).loc) {
        localHelperByName.set(h.name, h);
      }
    }

    const fileSubjectHits = new Map();
    const fileModules = new Set((node.imports || []).filter((imp) => knownProdModules.has(imp)));
    const testCards = [];

    for (const tc of node.test_cases || []) {
      totalTestCases += 1;
      const prodCalls = new Set();
      const prodModules = new Set();
      const localHelpersUsed = new Map();
      const sharedHelpersUsed = new Set();

      const inspectCalls = (callList, depth) => {
        for (const tok of callList || []) {
          const bare = tok.includes("::") ? tok.split("::").pop() : tok;
          if (localHelperByName.has(bare)) {
            const lh = localHelperByName.get(bare);
            if (!localHelpersUsed.has(lh.name)) {
              localHelpersUsed.set(lh.name, { name: lh.name, line: lh.line, loc: lh.loc });
              totalEdges += 1;
              if (depth < 1) inspectCalls(lh.calls, depth + 1);
            }
            continue;
          }
          const sharedMatch = resolveSharedHelper(tok, rel, node, sharedHelpersByName);
          if (sharedMatch) {
            sharedHelpersUsed.add(`${sharedMatch.file}::${sharedMatch.name}`);
            totalEdges += 1;
            continue;
          }
          const prodTarget = resolveProdTarget(tok, rel, node, prodByName);
          if (prodTarget) {
            const prodKey = `${prodTarget.file}::${prodTarget.name}`;
            calledProdKeysRepo.add(prodKey);
            prodCalls.add(prodTarget.name);
            if (prodTarget.module) {
              prodModules.add(prodTarget.module);
              fileModules.add(prodTarget.module);
            }
            fileSubjectHits.set(prodTarget.file, (fileSubjectHits.get(prodTarget.file) || 0) + 1);
            totalEdges += 1;
          }
        }
      };

      inspectCalls(tc.calls, 0);

      if (!isScoped) continue;

      const sortedModules = [...prodModules].sort();
      const sortedProdCalls = [...prodCalls].sort();
      const sortedLocalHelpers = [...localHelpersUsed.values()].sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
      const sortedSharedHelpers = [...sharedHelpersUsed].sort();
      const localHelperLocUsed = sortedLocalHelpers.reduce((sum, h) => sum + h.loc, 0);

      const card = {
        name: tc.name,
        line: tc.line,
        loc: tc.loc,
        assertions: tc.assertions,
        lines_per_assertion: tc.assertions > 0 ? Number((tc.loc / tc.assertions).toFixed(1)) : null,
        prod_modules: sortedModules,
        prod_calls: sortedProdCalls.slice(0, 15),
        local_helpers_used: sortedLocalHelpers,
        local_helper_loc_used: localHelperLocUsed,
        shared_helpers_used: sortedSharedHelpers,
      };
      testCards.push(card);
      allScopedTests.push({ file: rel, ...card, prod_call_set: prodCalls });

      if (sortedModules.length >= 3) {
        multiModuleTests.push({
          file: rel,
          name: tc.name,
          line: tc.line,
          loc: tc.loc,
          prod_modules: sortedModules,
        });
      }
      if (tc.assertions === 0) {
        zeroAssertionTests.push({ file: rel, name: tc.name, line: tc.line, loc: tc.loc });
      }
    }

    if (!isScoped) continue;

    const testSpanLocSum = (node.test_cases || []).reduce((sum, tc) => sum + tc.loc, 0);
    const localHelperLoc = Math.max(0, node.test_loc - testSpanLocSum);
    const sortedHelpers = [...(node.helpers || [])].sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
    const largestLocalHelper = sortedHelpers[0]
      ? { name: sortedHelpers[0].name, line: sortedHelpers[0].line, loc: sortedHelpers[0].loc }
      : null;

    const subjectFiles = [...fileSubjectHits.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([sf, hits]) => ({
        file: sf,
        prod_loc: files[sf]?.prod_loc || 0,
        call_hits: hits,
      }));

    testFileReports.push({
      file: rel,
      language: node.language,
      kind: node.kind,
      test_loc: node.test_loc,
      local_helper_loc: localHelperLoc,
      largest_local_helper: largestLocalHelper,
      tested_modules: [...fileModules].sort(),
      subject_files: subjectFiles,
      tests: testCards,
    });
  }

  // Duplicate mocked interfaces/traits (same-file OR repo-wide, touching at least one scoped file)
  const duplicateInterfaceMocks = [];
  for (const [iface, list] of implsByInterface.entries()) {
    if (list.length < 2) continue;
    if (!list.some((item) => scopedSet.has(item.file))) continue;
    const distinctMocks = new Map();
    for (const item of list) {
      const k = `${item.file}::${item.type}`;
      if (!distinctMocks.has(k)) {
        distinctMocks.set(k, { file: item.file, type: item.type, line: item.line, loc: item.loc });
      }
    }
    if (distinctMocks.size >= 2) {
      duplicateInterfaceMocks.push({
        interface: iface,
        count: distinctMocks.size,
        implementations: [...distinctMocks.values()].sort(
          (a, b) => a.file.localeCompare(b.file) || a.type.localeCompare(b.type),
        ),
      });
    }
  }
  duplicateInterfaceMocks.sort((a, b) => b.count - a.count || a.interface.localeCompare(b.interface));

  // Overlapping tests by shared resolved prod_calls (Jaccard >= 0.7 with >= 2 shared calls)
  const overlappingTests = [];
  for (let i = 0; i < allScopedTests.length; i += 1) {
    const a = allScopedTests[i];
    if (a.prod_call_set.size < 2) continue;
    for (let j = i + 1; j < allScopedTests.length; j += 1) {
      const b = allScopedTests[j];
      if (b.prod_call_set.size < 2) continue;
      let shared = 0;
      const sharedNames = [];
      for (const sym of a.prod_call_set) {
        if (b.prod_call_set.has(sym)) {
          shared += 1;
          sharedNames.push(sym);
        }
      }
      if (shared < 2) continue;
      const union = a.prod_call_set.size + b.prod_call_set.size - shared;
      const jaccard = shared / union;
      if (jaccard >= 0.7) {
        overlappingTests.push({
          similarity: Number(jaccard.toFixed(2)),
          shared_calls: sharedNames.sort(),
          tests: [
            { file: a.file, name: a.name, line: a.line },
            { file: b.file, name: b.name, line: b.line },
          ],
        });
      }
    }
  }
  overlappingTests.sort((a, b) => b.similarity - a.similarity || b.shared_calls.length - a.shared_calls.length);

  // Uncalled public production functions in scoped prod files (0 inbound test calls across entire repo)
  const uncalledProdSymbols = [];
  for (const rel of scopedFiles) {
    const node = files[rel];
    if (!node || (node.kind !== "prod" && node.kind !== "inline_tests")) continue;
    for (const sym of node.prod_symbols || []) {
      if (sym.kind !== "fn" || !sym.pub || sym.name.length < 4) continue;
      if (!calledProdKeysRepo.has(`${rel}::${sym.name}`)) {
        uncalledProdSymbols.push({ file: rel, name: sym.name, line: sym.line, loc: sym.loc });
      }
    }
  }

  return {
    summary: {
      files_indexed: graph.stats.files_indexed,
      total_test_cases: totalTestCases,
      total_helpers: totalHelpers,
      total_prod_symbols: totalProdSymbols,
      total_edges: totalEdges,
    },
    test_files: testFileReports.sort((a, b) => a.file.localeCompare(b.file)),
    duplicate_interface_mocks: duplicateInterfaceMocks,
    multi_module_tests: multiModuleTests.sort((a, b) => b.prod_modules.length - a.prod_modules.length || a.file.localeCompare(b.file)),
    overlapping_tests: overlappingTests.slice(0, 30),
    zero_assertion_tests: zeroAssertionTests.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    uncalled_prod_symbols: uncalledProdSymbols.slice(0, 40),
  };
}
