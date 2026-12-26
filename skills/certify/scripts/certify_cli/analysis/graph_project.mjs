/**
 * Relationship projections over the 13-language incremental Test Graph:
 * per-file/per-test cards (with 1-hop helper assertion propagation), duplicate mocked
 * interfaces, multi-module tests, overlapping tests, zero-assertion tests, and uncalled prod symbols.
 */

import path from "node:path";

export function packageRootForFile(relPath, pkgRoots = []) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  let best = "";
  for (const root of pkgRoots) {
    if (root && norm.startsWith(root) && root.length > best.length) {
      best = root;
    }
  }
  if (best) return best;
  const m = norm.match(/^((?:crates|packages|apps|services)\/[^/]+)\//);
  return m ? `${m[1]}/` : "";
}

function importMatchesFile(imp, targetFile, targetModule, language) {
  if (!imp) return false;
  if (language === "rust") {
    if (imp === targetModule) return true;
    const impParts = imp.split("::");
    const modParts = targetModule.split("::");
    return impParts[0] === modParts[0] && Boolean(impParts[1]) && impParts[1] === modParts[1];
  }
  if (language === "go") {
    const cleanImp = imp.replace(/\/+$/, "");
    if (cleanImp === targetModule || cleanImp.endsWith(`/${targetModule}`)) return true;
    // Match `github.com/org/mod/internal/foo` against `services/mod/internal/foo`
    const subM = cleanImp.match(/^[^/]+\/[^/]+\/[^/]+\/(.+)$/);
    if (subM && (targetModule === subM[1] || targetModule.endsWith(`/${subM[1]}`))) return true;
    return false;
  }
  const cleanImp = imp.replace(/^@\/|^~\//, "").replace(/^\.+\//, "").replace(/\.[^.]+$/, "");
  const cleanFile = targetFile.replace(/\.[^.]+$/, "");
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
      list.push({ file: rel, dir: path.posix.dirname(rel), module: node.module, language: node.language, ...sym });
      prodByName.set(sym.name, list);
    }
    if (node.kind === "test_helper") {
      for (const h of node.helpers || []) {
        const list = sharedHelpersByName.get(h.name) || [];
        list.push({ file: rel, dir: path.posix.dirname(rel), module: node.module, language: node.language, ...h });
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

function resolveSharedHelper(callToken, testFile, testDir, testNode, sharedHelpersByName, pkgRoots) {
  const bare = callToken.includes("::") ? callToken.split("::").pop() : callToken;
  const cands = (sharedHelpersByName.get(bare) || []).filter((s) => s.language === testNode.language);
  if (cands.length === 0) return null;

  // 1. Same directory (Go same-package *_test.go fixtures/mocks, colocated helpers)
  const sameDir = cands.find((s) => s.dir === testDir);
  if (sameDir) return sameDir;

  // 2. Imported helper module/file match
  const imported = cands.filter((s) =>
    (testNode.imports || []).some((imp) => importMatchesFile(imp, s.file, s.module, testNode.language)),
  );
  if (imported.length > 0) return imported[0];

  // 3. Same package/crate helper match
  const pkgRoot = packageRootForFile(testFile, pkgRoots);
  if (pkgRoot) {
    const samePkg = cands.filter((s) => s.file.startsWith(pkgRoot));
    if (samePkg.length > 0) return samePkg[0];
    return null;
  }

  return cands[0];
}

function resolveProdTarget(callToken, testFile, testDir, testNode, prodByName, pkgRoots) {
  const bare = callToken.includes("::") ? callToken.split("::").pop() : callToken;
  const cands = (prodByName.get(bare) || []).filter((c) => c.language === testNode.language);
  if (cands.length === 0) return null;

  // 1. Same file (inline tests) or same directory (Go whitebox/blackbox package tests, colocated TS/JS tests)
  const sameFile = cands.find((c) => c.file === testFile);
  if (sameFile) return sameFile;
  const sameDir = cands.filter((c) => c.dir === testDir);
  if (sameDir.length === 1) return sameDir[0];

  // 2. Imported module match
  const imported = cands.filter((c) =>
    (testNode.imports || []).some((imp) => importMatchesFile(imp, c.file, c.module, testNode.language)),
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

  // 3. Same crate/package/module root match (never jump across separate modules/packages without an import)
  const pkgRoot = packageRootForFile(testFile, pkgRoots);
  if (pkgRoot) {
    const samePkg = cands.filter((c) => c.file.startsWith(pkgRoot));
    if (samePkg.length === 1) return samePkg[0];
    return null;
  }

  // 4. Flat single-package repo unique symbol match (length >= 5)
  if (cands.length === 1 && bare.length >= 5 && !packageRootForFile(cands[0].file, pkgRoots)) return cands[0];

  return null;
}

function isBinaryEntrypointFile(relPath, node) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  return /(?:^|\/)(?:cmd|bin)\//.test(norm) || Boolean(node.is_main_pkg);
}

/**
 * Compute structured relationship projections for the scoped files (while preserving
 * repo-wide cross-references for duplicate mock interfaces and uncalled prod symbols).
 */
export function projectTestGraph(graph, scopedFiles) {
  const files = graph.files || {};
  const pkgRoots = graph.package_roots || [];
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
    const testDir = path.posix.dirname(rel);
    const localHelperByName = new Map();
    for (const h of node.helpers || []) {
      if (!localHelperByName.has(h.name) || h.loc > localHelperByName.get(h.name).loc) {
        localHelperByName.set(h.name, h);
      }
    }

    const fileSubjectHits = new Map();
    const fileModules = new Set();
    for (const imp of node.imports || []) {
      if (knownProdModules.has(imp)) fileModules.add(imp);
    }
    const testCards = [];

    for (const tc of node.test_cases || []) {
      totalTestCases += 1;
      const prodCalls = new Set();
      const prodModules = new Set();
      const localHelpersUsed = new Map();
      const sharedHelpersUsed = new Set();
      let delegatedAssertions = 0;

      const inspectCalls = (callList, depth) => {
        for (const tok of callList || []) {
          const bare = tok.includes("::") ? tok.split("::").pop() : tok;
          if (localHelperByName.has(bare)) {
            const lh = localHelperByName.get(bare);
            if (!localHelpersUsed.has(lh.name)) {
              localHelpersUsed.set(lh.name, { name: lh.name, line: lh.line, loc: lh.loc });
              delegatedAssertions += lh.assertions || 0;
              totalEdges += 1;
              if (depth < 1) inspectCalls(lh.calls, depth + 1);
            }
            continue;
          }
          const sharedMatch = resolveSharedHelper(tok, rel, testDir, node, sharedHelpersByName, pkgRoots);
          if (sharedMatch) {
            const key = `${sharedMatch.file}::${sharedMatch.name}`;
            if (!sharedHelpersUsed.has(key)) {
              sharedHelpersUsed.add(key);
              if (sharedMatch.dir === testDir) delegatedAssertions += sharedMatch.assertions || 0;
              totalEdges += 1;
            }
            continue;
          }
          const prodTarget = resolveProdTarget(tok, rel, testDir, node, prodByName, pkgRoots);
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

      const effectiveAssertions = tc.assertions + delegatedAssertions;
      const sortedModules = [...prodModules].sort();
      const sortedProdCalls = [...prodCalls].sort();
      const sortedLocalHelpers = [...localHelpersUsed.values()].sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
      const sortedSharedHelpers = [...sharedHelpersUsed].sort();
      const localHelperLocUsed = sortedLocalHelpers.reduce((sum, h) => sum + h.loc, 0);

      const card = {
        name: tc.name,
        line: tc.line,
        loc: tc.loc,
        assertions: effectiveAssertions,
        lines_per_assertion: effectiveAssertions > 0 ? Number((tc.loc / effectiveAssertions).toFixed(1)) : null,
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
      if (effectiveAssertions === 0) {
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

  // Uncalled production functions in scoped prod files (public symbols, plus non-trivial functions in binary entrypoints like cmd/ or package main)
  const uncalledProdSymbols = [];
  for (const rel of scopedFiles) {
    const node = files[rel];
    if (!node || (node.kind !== "prod" && node.kind !== "inline_tests")) continue;
    const includePrivate = isBinaryEntrypointFile(rel, node);
    for (const sym of node.prod_symbols || []) {
      if (sym.kind !== "fn" || sym.name.length < 4) continue;
      if (sym.name === "main" || sym.name === "init" || sym.name.startsWith("_")) continue;
      if (!sym.pub && !(includePrivate && sym.loc >= 10)) continue;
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
