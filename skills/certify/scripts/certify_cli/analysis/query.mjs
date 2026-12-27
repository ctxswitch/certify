/**
 * 6-edge Test Relationship Graph query engine & causal-chain projector.
 *
 * Resolves the 6 typed edges (EXERCISES, CALLS_PROD, USES_FIXTURE, DOUBLES, VERIFIES,
 * TOUCHES_RESOURCE), computes stratified (language, kind) normal baselines, and emits
 * causal leads grounded in xUnit Test Patterns / Software Engineering at Google / Fowler.
 */

import path from "node:path";
import { GRAPH_SCHEMA, isAnnotationFresh } from "../core/graph_store.mjs";
import { buildProdCoverageOverlay } from "./coverage_overlay.mjs";
import { clusterSimilarItems } from "./similarity.mjs";

const FRAMEWORK_HELPER_SKIP = new Set([
  "init", "TestMain", "main", "setUp", "tearDown", "beforeEach", "afterEach",
  "beforeAll", "afterAll", "constructor", "setUpClass", "tearDownClass",
  "setUpBeforeClass", "tearDownAfterClass",
]);

export function packageRootForFile(relPath, pkgRoots = []) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  let best = "";
  for (const root of pkgRoots) {
    if (root && norm.startsWith(root) && root.length > best.length) best = root;
  }
  if (best) return best;
  const m = norm.match(/^((?:crates|packages|apps|services)\/[^/]+)\//);
  return m ? `${m[1]}/` : "";
}

function percentile(sortedNums, p) {
  if (sortedNums.length === 0) return 0;
  return sortedNums[Math.min(sortedNums.length - 1, Math.floor((sortedNums.length - 1) * p))];
}

function distStats(values) {
  if (values.length === 0) return { median: 0, p90: 0 };
  const s = [...values].sort((a, b) => a - b);
  return {
    median: Number(percentile(s, 0.5).toFixed(2)),
    p90: Number(percentile(s, 0.9).toFixed(2)),
  };
}

function newStratumAccum() {
  return {
    files: 0,
    test_locs: [],
    lpas: [],
    mods: [],
    logic_fixture_locs: [],
    largest_logic_fixtures: [],
    doubles_counts: [],
  };
}

function finalizeStratum(acc) {
  return {
    test_files: acc.files,
    test_cases: acc.test_locs.length,
    test_loc: distStats(acc.test_locs),
    lines_per_assertion: distStats(acc.lpas),
    prod_modules_per_test: distStats(acc.mods),
    local_logic_fixture_loc: distStats(acc.logic_fixture_locs),
    largest_logic_fixture_loc: distStats(acc.largest_logic_fixtures),
    doubles_per_file: distStats(acc.doubles_counts),
  };
}

function rustFileModulePath(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  const m = norm.match(/^(?:crates\/([^/]+)\/)?src\/(.+)$/);
  if (!m) return null;
  const crateName = m[1] || "crate";
  const sub = m[2].replace(/(?:\/mod)?\.rs$/, "").replace(/\//g, "::");
  const segs = sub === "lib" || sub === "main" ? [] : sub.split("::");
  return { crateName, segs, full: segs.length > 0 ? `${crateName}::${segs.join("::")}` : crateName };
}

function rustImportMatchesSegs(relImp, rfSegs) {
  if (relImp.length === 0) return rfSegs.length <= 1;
  if (rfSegs.length === 0) return relImp.length <= 1;
  // Exact module match, imported symbol inside module (+1), or direct parent module import (-1)
  if (relImp.length === rfSegs.length) {
    return relImp.every((s, idx) => s === rfSegs[idx]);
  }
  if (relImp.length === rfSegs.length + 1) {
    return rfSegs.every((s, idx) => s === relImp[idx]);
  }
  if (rfSegs.length === relImp.length + 1) {
    return relImp.every((s, idx) => s === rfSegs[idx]);
  }
  return false;
}

function importMatchesFile(imp, targetFile, targetModule, language, fromDir = "", fromPkgRoot = "") {
  if (!imp) return false;
  if (language === "rust") {
    if (imp === targetModule) return true;
    const impParts = imp.split("::");
    const rf = rustFileModulePath(targetFile);
    if (rf) {
      // `crate::...` resolves inside the caller's own package root (e.g. `crates/server/`)
      if (impParts[0] === "crate") {
        if (fromPkgRoot && !targetFile.startsWith(fromPkgRoot)) return false;
        return rustImportMatchesSegs(impParts.slice(1), rf.segs);
      }
      // `super::...` resolves relative to fromDir's parent directory
      if (impParts[0] === "super" && fromDir) {
        let baseDir = fromDir;
        let idx = 0;
        while (idx < impParts.length && impParts[idx] === "super") {
          baseDir = path.posix.dirname(baseDir);
          idx += 1;
        }
        const rest = impParts.slice(idx);
        const cleanTarget = targetFile.replace(/(?:\/mod)?\.rs$/, "");
        if (rest.length === 0) return cleanTarget === baseDir || path.posix.dirname(targetFile) === baseDir;
        const resolved = path.posix.join(baseDir, ...rest);
        if (cleanTarget === resolved || cleanTarget.startsWith(`${resolved}/`)) return true;
        // Also support sibling module inside same dir (`super::script` from `mod tests` inside `expand.rs` -> `core/ai/script.rs`)
        const siblingResolved = path.posix.join(fromDir, ...rest);
        if (cleanTarget === siblingResolved || cleanTarget.startsWith(`${siblingResolved}/`)) return true;
        return false;
      }
      // Cross-crate or integration-test `use <crate_name>::...` (handles hyphen vs underscore crate names)
      const normCrate = rf.crateName.replace(/-/g, "_");
      const normImpCrate = impParts[0].replace(/-/g, "_");
      if (normImpCrate === normCrate) {
        return rustImportMatchesSegs(impParts.slice(1), rf.segs);
      }
      return false;
    }
    const modParts = targetModule.split("::");
    return impParts[0].replace(/-/g, "_") === modParts[0].replace(/-/g, "_") && Boolean(impParts[1]) && impParts[1] === modParts[1];
  }
  if (language === "go") {
    const cleanImp = imp.replace(/\/+$/, "");
    if (cleanImp === targetModule || cleanImp.endsWith(`/${targetModule}`)) return true;
    const subM = cleanImp.match(/^[^/]+\/[^/]+\/[^/]+\/(.+)$/);
    if (subM && (targetModule === subM[1] || targetModule.endsWith(`/${subM[1]}`))) return true;
    return false;
  }
  const cleanFile = targetFile.replace(/\.[^.]+$/, "");
  if (imp.startsWith(".") && fromDir) {
    const resolved = path.posix.normalize(path.posix.join(fromDir, imp)).replace(/\.[^.]+$/, "");
    if (cleanFile === resolved || cleanFile === `${resolved}/index`) return true;
  }
  const cleanImp = imp.replace(/^@\/|^~\//, "").replace(/^\.+\//, "").replace(/\.[^.]+$/, "");
  if (fromPkgRoot && !targetFile.startsWith(fromPkgRoot)) return false;
  if (language === "typescript" || language === "javascript") {
    return (
      cleanFile.endsWith(`/${cleanImp}`) ||
      cleanFile === cleanImp ||
      cleanFile.endsWith(`/${cleanImp}/index`)
    );
  }
  return (
    cleanFile.endsWith(`/${cleanImp}`) ||
    cleanFile === cleanImp ||
    cleanFile.endsWith(`/${cleanImp}/index`) ||
    cleanFile.includes(`/${cleanImp}/`)
  );
}

function buildIndices(files) {
  const prodByName = new Map();
  const prodFiles = [];
  const sharedFixturesByName = new Map();
  const siblingFixturesByDirAndName = new Map();
  const doublesByInterface = new Map();
  const doublesByTarget = new Map();
  const fixtureDeclFilesByName = new Map();

  for (const [rel, node] of Object.entries(files)) {
    const dir = path.posix.dirname(rel);
    if ((node.kind === "prod" || node.kind === "inline_tests") && !node.generated) {
      prodFiles.push({ file: rel, dir, module: node.module, language: node.language, node });
      for (const sym of node.prod_symbols || []) {
        const list = prodByName.get(sym.name) || [];
        list.push({ file: rel, dir, module: node.module, language: node.language, ...sym });
        prodByName.set(sym.name, list);
      }
    }
    if (node.kind === "test_helper") {
      for (const f of node.fixtures || []) {
        const list = sharedFixturesByName.get(f.name) || [];
        list.push({
          file: rel,
          dir,
          module: node.module,
          language: node.language,
          generated: node.generated,
          package_private: Boolean(node.package_private),
          ...f,
        });
        sharedFixturesByName.set(f.name, list);
        if (!node.generated && !f.is_method && f.name.length >= 4 && !FRAMEWORK_HELPER_SKIP.has(f.name)) {
          const declKey = `${node.language}::${f.name}`;
          const decls = fixtureDeclFilesByName.get(declKey) || { language: node.language, symbol: f.name, shared: new Set(), tests: new Set() };
          if (node.package_private) decls.tests.add(rel);
          else decls.shared.add(rel);
          fixtureDeclFilesByName.set(declKey, decls);
        }
      }
    } else if (node.kind === "test_file" || node.kind === "inline_tests") {
      for (const f of node.fixtures || []) {
        if (!f.is_method) {
          // Only Go shares package-level unexported helpers across separate *_test.go files in the same directory
          if (node.language === "go") {
            const key = `${dir}::${f.name}`;
            if (!siblingFixturesByDirAndName.has(key)) {
              siblingFixturesByDirAndName.set(key, { file: rel, dir, language: node.language, ...f });
            }
          }
          if (!node.generated && f.name.length >= 4 && !FRAMEWORK_HELPER_SKIP.has(f.name)) {
            const declKey = `${node.language}::${f.name}`;
            const decls = fixtureDeclFilesByName.get(declKey) || { language: node.language, symbol: f.name, shared: new Set(), tests: new Set() };
            decls.tests.add(rel);
            fixtureDeclFilesByName.set(declKey, decls);
          }
        }
      }
    }
    if (node.kind === "test_file" || node.kind === "inline_tests" || node.kind === "test_helper") {
      for (const im of node.interface_doubles || []) {
        const ifaceKey = `${node.language}::${im.interface}`;
        const list = doublesByInterface.get(ifaceKey) || [];
        list.push({ file: rel, language: node.language, kind: node.kind, ...im });
        doublesByInterface.set(ifaceKey, list);
      }
      for (const t of node.module_doubles || []) {
        const set = doublesByTarget.get(t) || new Set();
        set.add(rel);
        doublesByTarget.set(t, set);
      }
    }
  }

  return {
    prodByName,
    prodFiles,
    sharedFixturesByName,
    siblingFixturesByDirAndName,
    doublesByInterface,
    doublesByTarget,
    fixtureDeclFilesByName,
  };
}

const EXPLICIT_IMPORT_LANGUAGES = new Set([
  "go", "rust", "typescript", "javascript", "python", "ruby", "php", "zig",
]);

function qualifierMatchesTarget(qual, target, testNode = null, fromDir = "", fromPkgRoot = "") {
  if (!qual || !target) return false;
  const q = qual.toLowerCase();
  const modTail = String(target.module || "").split(/::|\/|\./).pop().toLowerCase();
  const dirTail = String(target.dir || "").split("/").pop().toLowerCase();
  const fileStem = path.posix.basename(String(target.file || "")).replace(/\.[^.]+$/, "").toLowerCase();
  if (q === modTail || q === dirTail || q === fileStem) return true;
  // Support explicit Go import aliases (`identity "github.com/enactr/api/.../session"`)
  if (testNode && testNode.language === "go" && Array.isArray(testNode.all_import_specs)) {
    for (const spec of testNode.all_import_specs) {
      if (spec.alias && spec.alias.toLowerCase() === q) {
        if (importMatchesFile(spec.module, target.file, target.module, "go", fromDir, fromPkgRoot)) return true;
      }
    }
  }
  return false;
}

function resolveSharedFixture(callToken, testFile, testDir, testPkgRoot, testNode, sharedByName, siblingByDirAndName) {
  const hasQual = callToken.includes("::");
  const qual = hasQual ? callToken.split("::")[0] : "";
  const bare = hasQual ? callToken.split("::").pop() : callToken;
  const cands = (sharedByName.get(bare) || []).filter(
    (s) => s.language === testNode.language && (!s.package_private || s.dir === testDir),
  );

  if (!hasQual) {
    const sameDir = cands.find((s) => s.dir === testDir);
    if (sameDir) return sameDir;
  }

  const imported = cands.filter((s) =>
    (testNode.imports || []).some((imp) => importMatchesFile(imp, s.file, s.module, testNode.language, testDir, testPkgRoot)),
  );
  if (hasQual) {
    const byQual = imported.filter((s) => qualifierMatchesTarget(qual, s, testNode, testDir, testPkgRoot));
    if (byQual.length > 0) return byQual[0];
  }
  if (imported.length > 0 && !hasQual) return imported[0];

  if (!hasQual && testNode.language === "go") {
    const sib = siblingByDirAndName.get(`${testDir}::${bare}`);
    if (sib && sib.file !== testFile && sib.language === testNode.language) return sib;
  }

  if (testPkgRoot && !hasQual && !EXPLICIT_IMPORT_LANGUAGES.has(testNode.language)) {
    const samePkg = cands.filter((s) => s.file.startsWith(testPkgRoot));
    if (samePkg.length > 0) return samePkg[0];
  }
  if (!hasQual && testNode.language === "rust") {
    const samePkg = cands.filter((s) => !testPkgRoot || s.file.startsWith(testPkgRoot));
    if (samePkg.length === 1) return samePkg[0];
  }
  return null;
}

function resolveProdTarget(callToken, testFile, testDir, testPkgRoot, testNode, prodByName, pkgRoots) {
  const hasQual = callToken.includes("::");
  const qual = hasQual ? callToken.split("::")[0] : "";
  const bare = hasQual ? callToken.split("::").pop() : callToken;
  const cands = (prodByName.get(bare) || []).filter((c) => c.language === testNode.language);
  if (cands.length === 0) return null;

  const sameFile = cands.find((c) => c.file === testFile);
  const sameDir = cands.filter((c) => c.dir === testDir);
  const imported = cands.filter((c) =>
    (testNode.imports || []).some((imp) => importMatchesFile(imp, c.file, c.module, testNode.language, testDir, testPkgRoot)),
  );

  if (hasQual) {
    const byQual = imported.filter((c) => qualifierMatchesTarget(qual, c, testNode, testDir, testPkgRoot));
    if (byQual.length > 0) return byQual[0];

    // Receiver method call (obj.Method()): in Go, only match real methods in same dir or imported packages
    if (testNode.language === "go") {
      if (sameFile && sameFile.is_method) return sameFile;
      const dirMethods = sameDir.filter((c) => c.is_method);
      if (dirMethods.length === 1) return dirMethods[0];
      const impMethods = imported.filter((c) => c.is_method && c.pub);
      if (impMethods.length === 1) return impMethods[0];
      return null;
    }

    if (sameFile) return sameFile;
    if (sameDir.length === 1) return sameDir[0];
    if (imported.length === 1) return imported[0];
    return null;
  }

  if (sameFile) return sameFile;
  if (sameDir.length === 1) return sameDir[0];
  if (sameDir.length > 1) {
    const nonMethod = sameDir.filter((c) => !c.is_method);
    if (nonMethod.length === 1) return nonMethod[0];
  }
  if (imported.length === 1) return imported[0];
  if (imported.length > 1) {
    const nonMethod = imported.filter((c) => !c.is_method);
    if (nonMethod.length === 1) return nonMethod[0];
    return imported[0];
  }

  if (!EXPLICIT_IMPORT_LANGUAGES.has(testNode.language)) {
    if (testPkgRoot) {
      const samePkg = cands.filter((c) => c.file.startsWith(testPkgRoot));
      if (samePkg.length === 1) return samePkg[0];
      return null;
    }
    if (cands.length === 1 && bare.length >= 5 && !packageRootForFile(cands[0].file, pkgRoots)) return cands[0];
  }
  return null;
}

function resolveImportedProdFiles(testNode, testDir, testPkgRoot, prodFiles) {
  const all = new Map();
  const singleFile = new Map();
  for (const imp of testNode.imports || []) {
    const hits = [];
    for (const pf of prodFiles) {
      if (pf.language !== testNode.language) continue;
      if (importMatchesFile(imp, pf.file, pf.module, testNode.language, testDir, testPkgRoot)) {
        hits.push(pf);
        all.set(pf.file, pf);
      }
    }
    if (hits.length === 1) singleFile.set(hits[0].file, hits[0]);
  }
  return { all: [...all.values()], singleFile: [...singleFile.values()] };
}

function propagateProdCalls(calledProdKeysRepo, files, prodByName, pkgRoots) {
  const reached = new Set(calledProdKeysRepo);
  const prodSymMap = new Map();
  let callsProdEdges = 0;

  for (const [rel, node] of Object.entries(files)) {
    if ((node.kind !== "prod" && node.kind !== "inline_tests") || node.generated) continue;
    for (const sym of node.prod_symbols || []) {
      prodSymMap.set(`${rel}::${sym.name}`, {
        rel,
        dir: path.posix.dirname(rel),
        pkgRoot: packageRootForFile(rel, pkgRoots),
        node,
        sym,
      });
    }
  }

  let frontier = [...calledProdKeysRepo];
  for (let hop = 0; hop < 2 && frontier.length > 0; hop += 1) {
    const next = [];
    for (const key of frontier) {
      const entry = prodSymMap.get(key);
      if (!entry) continue;
      for (const tok of entry.sym.calls || []) {
        const target = resolveProdTarget(tok, entry.rel, entry.dir, entry.pkgRoot, entry.node, prodByName, pkgRoots);
        if (!target) continue;
        const tKey = `${target.file}::${target.name}`;
        callsProdEdges += 1;
        if (!reached.has(tKey)) {
          reached.add(tKey);
          next.push(tKey);
        }
      }
    }
    frontier = next;
  }
  return { reached, callsProdEdges };
}

function computeTransitiveSutClosure(testNode, testDir, testPkgRoot, files, prodFiles, pkgRoots, stopAtFiles = new Set()) {
  const byFile = new Map(); // rel -> { file, dir, pkgRoot, module, node, requestedSymbols: Set|null }
  const queue = [];

  const enqueue = (rel, node, reqSyms) => {
    if (!rel || !node) return;
    const isWildcard = !reqSyms || reqSyms.includes("*");
    const existing = byFile.get(rel);
    if (existing) {
      if (existing.requestedSymbols === null) return; // already visited with wildcard
      if (isWildcard) {
        existing.requestedSymbols = null;
        queue.push(existing);
      } else {
        let added = false;
        for (const s of reqSyms) {
          if (!existing.requestedSymbols.has(s)) {
            existing.requestedSymbols.add(s);
            added = true;
          }
        }
        if (added) queue.push(existing);
      }
      return;
    }
    const entry = {
      file: rel,
      dir: path.posix.dirname(rel),
      pkgRoot: packageRootForFile(rel, pkgRoots),
      module: node.module || "",
      node,
      requestedSymbols: isWildcard ? null : new Set(reqSyms),
    };
    byFile.set(rel, entry);
    queue.push(entry);
  };

  const candidateFiles = prodFiles.concat(
    Object.entries(files)
      .filter(([, n]) => n.kind === "test_helper" && n.language === testNode.language)
      .map(([file, node]) => ({ file, dir: path.posix.dirname(file), module: node.module, language: node.language, node })),
  );

  // Seed from test's full import specs (preserving requested symbols for barrel files)
  const seedSpecs = testNode.all_import_specs?.length
    ? testNode.all_import_specs
    : (testNode.imports || []).map((m) => ({ module: m, is_reexport: false, symbols: ["*"] }));

  for (const sp of seedSpecs) {
    if (!sp?.module) continue;
    for (const pf of candidateFiles) {
      if (pf.language !== testNode.language) continue;
      if (importMatchesFile(sp.module, pf.file, pf.module, testNode.language, testDir, testPkgRoot)) {
        enqueue(pf.file, pf.node, sp.symbols);
      }
    }
  }

  let head = 0;
  const maxNodes = 250;
  while (head < queue.length && byFile.size < maxNodes) {
    const cur = queue[head];
    head += 1;
    // Do NOT traverse outgoing imports of a fully mocked local module (replaced at runtime by test double)
    if (stopAtFiles.has(cur.file)) continue;
    const specs = cur.node.all_import_specs?.length
      ? cur.node.all_import_specs
      : (cur.node.imports || []).map((m) => ({ module: m, is_reexport: false, symbols: ["*"] }));

    for (const sp of specs) {
      if (!sp?.module) continue;
      // Symbol-filtered barrel traversal: skip unrelated re-exports when caller imported specific named symbols
      if (sp.is_reexport && cur.requestedSymbols !== null) {
        const syms = sp.symbols || [];
        if (!syms.includes("*") && !syms.some((s) => cur.requestedSymbols.has(s))) continue;
      }
      for (const pf of candidateFiles) {
        if (pf.language !== cur.node.language) continue;
        if (importMatchesFile(sp.module, pf.file, pf.module, cur.node.language, cur.dir, cur.pkgRoot)) {
          enqueue(pf.file, pf.node, sp.is_reexport ? null : sp.symbols);
        }
      }
    }
  }

  return [...byFile.values()];
}

function evaluateDoubleReachability(testNode, testDir, testPkgRoot, files, prodFiles, pkgRoots) {
  const details = testNode.module_double_details || [];
  if (details.length === 0) return [];

  // Identify fully mocked local modules so BFS stops at the mock boundary instead of walking mocked-out children
  const fullMockedLocalFiles = new Set();
  for (const d of details) {
    if (d.partial) continue;
    for (const pf of prodFiles) {
      if (pf.language !== testNode.language) continue;
      if (importMatchesFile(d.target, pf.file, pf.module, testNode.language, testDir, testPkgRoot)) {
        fullMockedLocalFiles.add(pf.file);
      }
    }
  }

  const closure = computeTransitiveSutClosure(testNode, testDir, testPkgRoot, files, prodFiles, pkgRoots, fullMockedLocalFiles);
  if (closure.length === 0) return [];

  const closureFileSet = new Set(closure.map((c) => c.file));

  return details.map((d) => {
    const targetLocalFiles = new Set();
    for (const pf of prodFiles) {
      if (pf.language !== testNode.language) continue;
      if (importMatchesFile(d.target, pf.file, pf.module, testNode.language, testDir, testPkgRoot)) {
        targetLocalFiles.add(pf.file);
      }
    }

    const reachedIn = [];
    const importedSymbolsFromTarget = new Set();
    let sawWildcardOrDefault = false;
    const wantSymbols = d.partial && Array.isArray(d.symbols) && d.symbols.length > 0;

    for (const cf of closure) {
      // A fully mocked local module is replaced by its test double at runtime; its own internal imports never execute
      if (fullMockedLocalFiles.has(cf.file)) continue;
      for (const sp of cf.node.all_import_specs || []) {
        let modMatches = sp.module === d.target || sp.module.startsWith(`${d.target}/`);
        if (!modMatches && targetLocalFiles.size > 0) {
          for (const tf of targetLocalFiles) {
            if (importMatchesFile(sp.module, tf, files[tf]?.module || "", cf.node.language, cf.dir, cf.pkgRoot)) {
              modMatches = true;
              break;
            }
          }
        }
        if (!modMatches && testNode.language === "python") {
          modMatches = sp.module.startsWith(`${d.target}.`) || d.target.startsWith(`${sp.module}.`);
        }
        if (!modMatches) continue;

        const syms = sp.symbols || [];
        if (syms.includes("*") || syms.includes("default")) sawWildcardOrDefault = true;
        for (const s of syms) importedSymbolsFromTarget.add(s);

        if (!wantSymbols) {
          reachedIn.push(cf.file);
        } else if (syms.includes("*") || d.symbols.some((s) => syms.includes(s))) {
          reachedIn.push(cf.file);
        }
      }
    }

    if (reachedIn.length === 0 && targetLocalFiles.size > 0 && !wantSymbols) {
      for (const tf of targetLocalFiles) {
        if (closureFileSet.has(tf)) reachedIn.push(tf);
      }
    }

    // For full module mocks declaring >= 2 explicit named exports (e.g., `{ agentClient, workspaceClient }`),
    // report any individual stubbed export that no unmocked file in the SUT closure imports.
    const unreachedSymbols = [];
    if (!d.partial && reachedIn.length > 0 && !sawWildcardOrDefault && Array.isArray(d.symbols) && d.symbols.length >= 2) {
      for (const sym of d.symbols) {
        if (!importedSymbolsFromTarget.has(sym)) unreachedSymbols.push(sym);
      }
    }

    const uniqueReached = [...new Set(reachedIn)].sort();
    return {
      target: d.target,
      line: d.line,
      partial: Boolean(d.partial),
      symbols: d.symbols || [],
      sut_reaches: uniqueReached.length > 0,
      reached_in: uniqueReached.slice(0, 5),
      ...(unreachedSymbols.length > 0 ? { unreached_symbols: unreachedSymbols } : {}),
    };
  });
}

function isBinaryEntrypointFile(relPath, node) {
  return /(?:^|\/)(?:cmd|bin)\//.test(String(relPath || "").replace(/\\/g, "/")) || Boolean(node.is_main_pkg);
}

/**
 * Project the 5-node, 6-edge Test Relationship Graph onto scopedFiles.
 */
export function projectTestGraph(graph, scopedFiles, opts = {}) {
  const files = graph.files || {};
  const annotations = graph.annotations || {};
  const pkgRoots = graph.package_roots || [];
  const includeAnnotated = Boolean(opts.includeAnnotated);
  const coverageOverlay = opts.coverage ? buildProdCoverageOverlay(opts.coverage, files, scopedFiles, pkgRoots) : null;
  const hasCoverage = Boolean(opts.hasCoverage) || Boolean(coverageOverlay);
  const annotatedBenign = [];
  const filterAnnotated = (list) => {
    if (includeAnnotated) return list;
    const out = [];
    for (const item of list) {
      const ann = item.signal_key ? annotations[item.signal_key] : null;
      if (ann && isAnnotationFresh(ann, files)) {
        annotatedBenign.push({ key: item.signal_key, verdict: ann.verdict || "benign", note: ann.note || "" });
        continue;
      }
      out.push(item);
    }
    return out;
  };
  const scopedSet = new Set(scopedFiles);
  const {
    prodByName,
    prodFiles,
    sharedFixturesByName,
    siblingFixturesByDirAndName,
    doublesByInterface,
    doublesByTarget,
    fixtureDeclFilesByName,
  } = buildIndices(files);

  const calledProdKeysRepo = new Set();
  const testedProdFilesRepo = new Set();
  const sharedFixtureFanIn = new Map();
  const siblingFixturesCalled = new Set();
  const prodExercisedByTests = new Map(); // prodFile -> Map<testFile, { kind, symbols: Set<string> }>
  const repoFixturesForSimilarity = new Map(); // lang -> Array<item>
  const repoTestsForSimilarity = new Map(); // lang -> Array<item>
  const sketchByTestId = new Map();

  const recordProdExercise = (prodFile, prodSym, testFile, testKind) => {
    if (!prodFile || !testFile) return;
    let byTest = prodExercisedByTests.get(prodFile);
    if (!byTest) {
      byTest = new Map();
      prodExercisedByTests.set(prodFile, byTest);
    }
    let entry = byTest.get(testFile);
    if (!entry) {
      entry = { kind: testKind, symbols: new Set() };
      byTest.set(testFile, entry);
    }
    if (prodSym) entry.symbols.add(prodSym);
  };

  const repoAccum = newStratumAccum();
  const byLangAccum = new Map();
  const byStratumAccum = new Map();
  const getAccum = (map, key) => {
    if (!map.has(key)) map.set(key, newStratumAccum());
    return map.get(key);
  };

  const edgeCounts = { exercises: 0, calls_prod: 0, uses_fixture: 0, doubles: 0, verifies: 0, touches_resource: 0 };
  let totalProdSymbols = 0;
  let totalTestCases = 0;
  let totalFixtures = 0;
  let totalTestDoubles = 0;

  const repoImplCountByIface = new Map();
  for (const [ifaceKey, list] of doublesByInterface.entries()) {
    repoImplCountByIface.set(ifaceKey, new Set(list.map((x) => `${x.file}::${x.type}`)).size);
  }

  const allFileRecords = [];

  for (const [rel, node] of Object.entries(files)) {
    if (!node.generated) totalProdSymbols += (node.prod_symbols || []).length;
    totalFixtures += (node.fixtures || []).length;
    const fileDoublesCount = (node.interface_doubles || []).length + (node.module_doubles || []).length;
    totalTestDoubles += fileDoublesCount;
    edgeCounts.doubles += fileDoublesCount;
    if (node.setup_resources) edgeCounts.touches_resource += node.setup_resources.total;
    for (const tc of node.test_cases || []) {
      if (tc.resources) edgeCounts.touches_resource += tc.resources.total;
    }

    if (!node.generated && (node.kind === "test_file" || node.kind === "inline_tests" || node.kind === "test_helper")) {
      const fixBucket = repoFixturesForSimilarity.get(node.language) || [];
      for (const f of node.fixtures || []) {
        if (f.kind !== "fn" || f.is_method || FRAMEWORK_HELPER_SKIP.has(f.name)) continue;
        if (f.loc >= 5 && (f.token_count || 0) >= 16 && Array.isArray(f.shingles) && f.shingles.length >= 4) {
          fixBucket.push({
            file: rel,
            name: f.name,
            item_kind: node.kind === "test_helper" ? "shared_fixture" : "local_fixture",
            interface_name: null,
            line: f.line,
            loc: f.loc,
            token_count: f.token_count,
            shingles: f.shingles,
          });
        }
      }
      for (const im of node.interface_doubles || []) {
        if (im.loc >= 8 && (im.token_count || 0) >= 16 && Array.isArray(im.shingles) && im.shingles.length >= 4) {
          fixBucket.push({
            file: rel,
            name: im.type,
            item_kind: "interface_double",
            interface_name: im.interface,
            line: im.line,
            loc: im.loc,
            token_count: im.token_count,
            shingles: im.shingles,
          });
        }
      }
      if (fixBucket.length > 0) repoFixturesForSimilarity.set(node.language, fixBucket);
    }

    if (node.kind !== "test_file" && node.kind !== "inline_tests") continue;

    const testDir = path.posix.dirname(rel);
    const testPkgRoot = packageRootForFile(rel, pkgRoots);
    const stratumKey = `${node.language}:${node.kind}`;
    const langAcc = getAccum(byLangAccum, node.language);
    const stratAcc = getAccum(byStratumAccum, stratumKey);

    const localFixtureByName = new Map();
    for (const f of node.fixtures || []) {
      if (f.is_method) continue;
      if (!localFixtureByName.has(f.name) || f.loc > localFixtureByName.get(f.name).loc) {
        localFixtureByName.set(f.name, f);
      }
    }

    const { all: importedProdAll, singleFile: importedProdSingle } = resolveImportedProdFiles(
      node, testDir, testPkgRoot, prodFiles,
    );
    const importedProdSymByName = new Map();
    for (const pf of importedProdSingle) {
      for (const sym of pf.node.prod_symbols || []) {
        if (!importedProdSymByName.has(sym.name)) {
          importedProdSymByName.set(sym.name, { file: pf.file, module: pf.module, ...sym });
        }
      }
    }
    const fileReferencedImportedVals = [];
    const fileRefSet = new Set(node.file_refs || []);
    for (const sym of importedProdSymByName.values()) {
      if (sym.kind === "val" && fileRefSet.has(sym.name)) fileReferencedImportedVals.push(sym);
    }

    const fileSubjectHits = new Map();
    const fileModules = new Set();
    for (const pf of importedProdSingle) {
      testedProdFilesRepo.add(pf.file);
      if (pf.module) fileModules.add(pf.module);
      if (!fileSubjectHits.has(pf.file)) fileSubjectHits.set(pf.file, { hits: 0, via: "import" });
      edgeCounts.exercises += 1;
    }

    const localFixturesCalledInFile = new Set();
    const declaredHandleSet = new Set(node.declared_mock_handles || []);
    const doubleTypeSet = new Set((node.interface_doubles || []).map((im) => im.type));
    const unresetHandleByTest = new Map();
    for (const ct of node.shared_state_hygiene?.coupled_tests || []) {
      unresetHandleByTest.set(ct.name, ct.handles || []);
    }
    const unpairedByTest = new Map();
    for (const mut of node.unpaired_env_mutations || []) {
      const owner = mut.test_name || "<setup>";
      const list = unpairedByTest.get(owner) || [];
      list.push({ kind: mut.kind, line: mut.line, detail: mut.detail });
      unpairedByTest.set(owner, list);
    }
    const seenTestIds = new Set();
    const testCards = [];

    for (const tc of node.test_cases || []) {
      totalTestCases += 1;
      const prodCalls = new Set();
      const prodModules = new Set();
      const localFixturesUsed = new Map();
      const sharedFixturesUsed = new Set();
      let delState = 0;
      let delInteraction = 0;

      const inspectCalls = (callList, depth) => {
        for (const tok of callList || []) {
          const bare = tok.includes("::") ? tok.split("::").pop() : tok;
          if (localFixtureByName.has(bare)) {
            const lf = localFixtureByName.get(bare);
            localFixturesCalledInFile.add(lf.name);
            if (!localFixturesUsed.has(lf.name)) {
              localFixturesUsed.set(lf.name, { name: lf.name, line: lf.line, loc: lf.loc, fixture_kind: lf.fixture_kind || "data" });
              delState += lf.verifications?.state || 0;
              delInteraction += lf.verifications?.interaction || 0;
              edgeCounts.uses_fixture += 1;
              if (depth < 1) inspectCalls(lf.calls, depth + 1);
            }
            continue;
          }
          const sharedMatch = resolveSharedFixture(
            tok, rel, testDir, testPkgRoot, node, sharedFixturesByName, siblingFixturesByDirAndName,
          );
          if (sharedMatch) {
            const key = `${sharedMatch.file}::${sharedMatch.name}`;
            siblingFixturesCalled.add(key);
            if (!sharedFixturesUsed.has(key)) {
              sharedFixturesUsed.add(key);
              sharedFixtureFanIn.set(key, (sharedFixtureFanIn.get(key) || 0) + 1);
              if (sharedMatch.dir === testDir) {
                delState += sharedMatch.verifications?.state || 0;
                delInteraction += sharedMatch.verifications?.interaction || 0;
              }
              edgeCounts.uses_fixture += 1;
              if (depth < 1 && (sharedMatch.dir === testDir || (testPkgRoot && sharedMatch.file.startsWith(testPkgRoot)))) {
                inspectCalls(sharedMatch.calls, depth + 1);
              }
            }
            continue;
          }
          const prodTarget = resolveProdTarget(tok, rel, testDir, testPkgRoot, node, prodByName, pkgRoots);
          if (prodTarget) {
            calledProdKeysRepo.add(`${prodTarget.file}::${prodTarget.name}`);
            testedProdFilesRepo.add(prodTarget.file);
            recordProdExercise(prodTarget.file, prodTarget.name, rel, node.kind);
            prodCalls.add(prodTarget.name);
            if (prodTarget.module) {
              prodModules.add(prodTarget.module);
              fileModules.add(prodTarget.module);
            }
            const cur = fileSubjectHits.get(prodTarget.file) || { hits: 0, via: "call" };
            fileSubjectHits.set(prodTarget.file, { hits: cur.hits + 1, via: "call" });
            edgeCounts.exercises += 1;
          }
        }
      };

      inspectCalls(tc.calls, 0);

      // Value/callback references to explicitly imported single-file prod symbols (e.g. `lines.map(parseLogLine)`, `routes`)
      for (const ref of tc.refs || []) {
        const sym = importedProdSymByName.get(ref);
        if (!sym || prodCalls.has(sym.name)) continue;
        calledProdKeysRepo.add(`${sym.file}::${sym.name}`);
        testedProdFilesRepo.add(sym.file);
        recordProdExercise(sym.file, sym.name, rel, node.kind);
        prodCalls.add(sym.name);
        if (sym.module) {
          prodModules.add(sym.module);
          fileModules.add(sym.module);
        }
        const cur = fileSubjectHits.get(sym.file) || { hits: 0, via: "ref" };
        fileSubjectHits.set(sym.file, { hits: cur.hits + 1, via: cur.via === "call" ? "call" : "ref" });
        edgeCounts.exercises += 1;
      }
      if (prodCalls.size === 0 && fileReferencedImportedVals.length > 0) {
        for (const sym of fileReferencedImportedVals) {
          calledProdKeysRepo.add(`${sym.file}::${sym.name}`);
          testedProdFilesRepo.add(sym.file);
          prodCalls.add(sym.name);
          if (sym.module) {
            prodModules.add(sym.module);
            fileModules.add(sym.module);
          }
          edgeCounts.exercises += 1;
        }
      }

      const stateAsserts = (tc.verifications?.state || 0) + delState;
      const interactionAsserts = (tc.verifications?.interaction || 0) + delInteraction;
      const totalAsserts = stateAsserts + interactionAsserts;
      edgeCounts.verifies += totalAsserts;

      const lpa = totalAsserts > 0 ? Number((tc.loc / totalAsserts).toFixed(1)) : null;
      const interRatio = totalAsserts > 0 ? Number((interactionAsserts / totalAsserts).toFixed(2)) : 0;
      const sortedModules = [...prodModules].sort();
      const sortedProdCalls = [...prodCalls].sort();
      const sortedLocalFixtures = [...localFixturesUsed.values()].sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
      const sortedSharedFixtures = [...sharedFixturesUsed].sort();

      if (!node.generated) {
        for (const acc of [repoAccum, langAcc, stratAcc]) {
          acc.mods.push(sortedModules.length);
          if (!tc.has_loop) {
            acc.test_locs.push(tc.loc);
            if (lpa !== null) acc.lpas.push(lpa);
          }
        }
      }

      let testId = `${rel}::${tc.name}`;
      if (seenTestIds.has(testId)) testId = `${rel}::${tc.name}@L${tc.line}`;
      seenTestIds.add(testId);

      if (!node.generated && !tc.has_loop && tc.loc >= 5 && (tc.token_count || 0) >= 20 && Array.isArray(tc.shingles) && tc.shingles.length >= 5) {
        const testBucket = repoTestsForSimilarity.get(node.language) || [];
        testBucket.push({
          id: testId,
          file: rel,
          name: tc.name,
          line: tc.line,
          loc: tc.loc,
          token_count: tc.token_count,
          shingles: tc.shingles,
        });
        repoTestsForSimilarity.set(node.language, testBucket);
      }

      if (scopedSet.has(rel)) {
        if (tc.token_count && Array.isArray(tc.shingles) && tc.shingles.length > 0) {
          sketchByTestId.set(testId, { token_count: tc.token_count, shingles: tc.shingles });
        }

        const doublesUsed = new Set();
        for (const tok of [...(tc.calls || []), ...(tc.refs || [])]) {
          const bare = tok.includes("::") ? tok.split("::").pop() : tok;
          if (declaredHandleSet.has(bare) || doubleTypeSet.has(bare)) doublesUsed.add(bare);
        }

        testCards.push({
          id: testId,
          file: rel,
          name: tc.name,
          line: tc.line,
          end_line: tc.end_line || tc.line + tc.loc - 1,
          loc: tc.loc,
          language: node.language,
          kind: node.kind,
          stratum: stratumKey,
          has_loop: Boolean(tc.has_loop),
          verifications: {
            state: stateAsserts,
            interaction: interactionAsserts,
            total: totalAsserts,
            interaction_ratio: interRatio,
          },
          lines_per_assertion: lpa,
          exercises: {
            modules: sortedModules,
            calls: sortedProdCalls.slice(0, 15),
          },
          fixtures: {
            local: sortedLocalFixtures,
            shared: sortedSharedFixtures,
          },
          doubles_used: [...doublesUsed].sort(),
          unreset_handles_used: [...(unresetHandleByTest.get(tc.name) || [])].sort(),
          resources: tc.resources || null,
          unpaired_env_mutations: unpairedByTest.get(tc.name) || [],
        });
      }
    }

    for (const f of node.fixtures || []) {
      for (const tok of f.calls || []) {
        const bare = tok.includes("::") ? tok.split("::").pop() : tok;
        if (bare !== f.name && localFixtureByName.has(bare)) localFixturesCalledInFile.add(bare);
      }
    }

    const logicFixtures = (node.fixtures || []).filter((f) => f.kind === "fn" && !f.is_method && f.fixture_kind === "logic");
    const dataFixtures = (node.fixtures || []).filter((f) => f.kind === "fn" && !f.is_method && f.fixture_kind !== "logic");
    const localLogicFixtureLoc = logicFixtures.reduce((s, f) => s + f.loc, 0);
    const localDataFixtureLoc = dataFixtures.reduce((s, f) => s + f.loc, 0);
    const sortedLogic = [...logicFixtures].sort((a, b) => b.loc - a.loc || a.name.localeCompare(b.name));
    const largestLogicFixture = sortedLogic[0]
      ? { name: sortedLogic[0].name, line: sortedLogic[0].line, loc: sortedLogic[0].loc, control_flow: sortedLogic[0].control_flow || 0 }
      : null;

    if (!node.generated) {
      for (const acc of [repoAccum, langAcc, stratAcc]) {
        acc.files += 1;
        acc.logic_fixture_locs.push(localLogicFixtureLoc);
        acc.largest_logic_fixtures.push(largestLogicFixture ? largestLogicFixture.loc : 0);
        acc.doubles_counts.push(fileDoublesCount);
      }
    }

    if (!scopedSet.has(rel)) continue;

    const subjectFiles = [...fileSubjectHits.entries()]
      .sort((a, b) => b[1].hits - a[1].hits || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([sf, info]) => {
        const cov = coverageOverlay?.byProdFile.get(sf) || null;
        return {
          file: sf,
          prod_loc: files[sf]?.prod_loc || 0,
          call_hits: info.hits,
          via: info.via,
          ...(cov ? { coverage: cov } : {}),
        };
      });

    const mockedInterfaces = (node.interface_doubles || []).map((im) => ({
      interface: im.interface,
      type: im.type,
      line: im.line,
      loc: im.loc,
      control_flow: im.control_flow || 0,
      repo_impl_count: repoImplCountByIface.get(`${node.language}::${im.interface}`) || 1,
    }));

    const targetReachability = evaluateDoubleReachability(node, testDir, testPkgRoot, files, prodFiles, pkgRoots);

    allFileRecords.push({
      file: rel,
      language: node.language,
      kind: node.kind,
      stratum: stratumKey,
      test_loc: node.test_loc,
      exercises: { modules: [...fileModules].sort(), files: subjectFiles },
      fixtures: { data_loc: localDataFixtureLoc, logic_loc: localLogicFixtureLoc, largest_logic: largestLogicFixture },
      doubles: {
        interfaces: mockedInterfaces,
        targets: node.module_doubles || [],
        target_reachability: targetReachability,
        total: fileDoublesCount,
      },
      setup_resources: node.setup_resources || null,
      shared_state_hygiene: node.shared_state_hygiene || null,
      unpaired_env_mutations: node.unpaired_env_mutations || [],
      test_smells: node.test_smells || [],
      tests: testCards,
      _local_fixtures_all: node.fixtures || [],
      _local_fixtures_called: localFixturesCalledInFile,
      _has_prod_imports: importedProdAll.length > 0,
    });
  }

  const repoBaseline = finalizeStratum(repoAccum);
  const langBaselines = Object.fromEntries([...byLangAccum.entries()].map(([k, acc]) => [k, finalizeStratum(acc)]));
  const stratumBaselines = Object.fromEntries([...byStratumAccum.entries()].map(([k, acc]) => [k, finalizeStratum(acc)]));

  const pickBaseline = (language, kind) => {
    const sk = `${language}:${kind}`;
    if (stratumBaselines[sk] && stratumBaselines[sk].test_files >= 8) return { name: sk, stats: stratumBaselines[sk] };
    if (langBaselines[language] && langBaselines[language].test_files >= 5) return { name: language, stats: langBaselines[language] };
    return { name: "repo", stats: repoBaseline };
  };

  // Causal-chain lead accumulators (test-case granularity wherever a Test node executes)
  const zeroVerificationTests = [];
  const interactionHeavyTests = [];
  const sparseVerificationOutliers = [];
  const heavyDoubleOutliers = [];
  const unreachedDoubles = [];
  const unresetSharedState = [];
  const unpairedEnvMutations = [];
  const resourceExposures = [];
  const logicFixtureOutliers = [];
  const unusedLocalFixtures = [];
  const scopeOutliers = [];
  const sizeOutliers = [];
  const conditionalTestLogic = [];
  const chainedTestScenarios = [];
  const tableDrivenCandidates = [];
  const zeroExerciseTests = [];

  const usedBaselines = { repo: repoBaseline };
  const scopedSharedFixtures = new Set();
  const testFileReports = [];
  const allTestNodes = [];

  for (const rec of allFileRecords) {
    const { name: baseName, stats: base } = pickBaseline(rec.language, rec.kind);
    usedBaselines[baseName] = base;

    const modThreshold = Math.max(Math.floor(base.prod_modules_per_test.p90 * 1.5), Math.ceil(base.prod_modules_per_test.median * 2), 2);
    const lpaThreshold = Math.max(base.lines_per_assertion.p90, base.lines_per_assertion.median * 2.5, 25);
    const locThreshold = Math.max(base.test_loc.p90, base.test_loc.median * 3, 80);
    const logicFixtureThreshold = Math.max(base.largest_logic_fixture_loc.p90, base.largest_logic_fixture_loc.median * 2, 40);
    const totalLogicThreshold = Math.max(base.local_logic_fixture_loc.p90, base.local_logic_fixture_loc.median * 2, 60);
    const doublesThreshold = Math.max(base.doubles_per_file.p90, 3);

    const unusedInFile = [];
    for (const f of rec._local_fixtures_all) {
      if (f.kind !== "fn" || f.is_method || FRAMEWORK_HELPER_SKIP.has(f.name)) continue;
      if (f.used_outside_def === false && !rec._local_fixtures_called.has(f.name) && !siblingFixturesCalled.has(`${rec.file}::${f.name}`)) {
        unusedInFile.push({ name: f.name, line: f.line, loc: f.loc });
        unusedLocalFixtures.push({ signal_key: `unused_fixture:${rec.file}:${f.name}`, file: rec.file, name: f.name, line: f.line, loc: f.loc });
      }
    }

    if (rec.doubles.total > doublesThreshold) {
      heavyDoubleOutliers.push({
        signal_key: `heavy_double:${rec.file}`,
        file: rec.file,
        doubles: rec.doubles.total,
        targets: rec.doubles.targets,
        stratum: baseName,
        median: base.doubles_per_file.median,
        p90: base.doubles_per_file.p90,
      });
    }

    // Per-test-case resource exposures (+ non-test setup resources extracted directly without residual subtraction)
    const testIdByName = new Map();
    for (const tc of rec.tests) {
      if (!testIdByName.has(tc.name)) testIdByName.set(tc.name, tc.id);
      tc.stratum = baseName;
      allTestNodes.push(tc);
    }
    for (const tc of rec.tests) {
      if (!tc.resources) continue;
      resourceExposures.push({
        signal_key: `resource:${rec.file}:${tc.name}`,
        test_id: tc.id,
        file: rec.file,
        name: tc.name,
        line: tc.line,
        language: rec.language,
        ...tc.resources,
      });
    }
    if (rec.setup_resources) {
      resourceExposures.push({
        signal_key: `resource:${rec.file}:<setup>`,
        file: rec.file,
        name: "<setup>",
        line: 1,
        language: rec.language,
        ...rec.setup_resources,
      });
    }

    if (rec.shared_state_hygiene) {
      const coupled = (rec.shared_state_hygiene.coupled_tests || []).map((ct) => ({
        test_id: testIdByName.get(ct.name) || `${rec.file}::${ct.name}`,
        ...ct,
      }));
      unresetSharedState.push({
        signal_key: `unreset_state:${rec.file}`,
        file: rec.file,
        language: rec.language,
        ...rec.shared_state_hygiene,
        coupled_tests: coupled,
      });
    }

    for (const mut of rec.unpaired_env_mutations || []) {
      const owner = mut.test_name || "<setup>";
      const ownerId = owner !== "<setup>" ? testIdByName.get(owner) || `${rec.file}::${owner}` : null;
      unpairedEnvMutations.push({
        signal_key: `unpaired_env:${rec.file}:${owner}:${mut.kind}`,
        ...(ownerId ? { test_id: ownerId } : {}),
        file: rec.file,
        name: owner,
        language: rec.language,
        kind: mut.kind,
        line: mut.line,
        detail: mut.detail,
      });
    }

    for (const tr of rec.doubles.target_reachability || []) {
      if (!tr.sut_reaches) {
        const symSuffix = tr.partial && tr.symbols.length > 0 ? `:${tr.symbols.join(",")}` : "";
        unreachedDoubles.push({
          signal_key: `unreached_double:${rec.file}:${tr.target}${symSuffix}`,
          file: rec.file,
          target: tr.target,
          line: tr.line,
          partial: tr.partial,
          symbols: tr.symbols,
        });
      } else if (Array.isArray(tr.unreached_symbols) && tr.unreached_symbols.length > 0) {
        unreachedDoubles.push({
          signal_key: `unreached_double:${rec.file}:${tr.target}:${tr.unreached_symbols.join(",")}`,
          file: rec.file,
          target: tr.target,
          line: tr.line,
          partial: false,
          symbols: tr.unreached_symbols,
          unreached_exports_only: true,
        });
      }
    }

    for (const sm of rec.test_smells || []) {
      const ownerId = testIdByName.get(sm.test_name) || `${rec.file}::${sm.test_name}`;
      if (sm.kind === "conditional_test_logic") {
        conditionalTestLogic.push({
          signal_key: `conditional_test:${rec.file}:${sm.test_name}`,
          test_id: ownerId,
          file: rec.file,
          name: sm.test_name,
          line: sm.line,
          detail: sm.detail,
        });
      } else if (sm.kind === "manual_unmount_chain") {
        chainedTestScenarios.push({
          signal_key: `chained_test:${rec.file}:${sm.test_name}`,
          test_id: ownerId,
          file: rec.file,
          name: sm.test_name,
          line: sm.line,
          unmount_count: sm.count,
          detail: sm.detail,
        });
      }
    }

    if (rec.fixtures.largest_logic && rec.fixtures.largest_logic.loc > logicFixtureThreshold) {
      logicFixtureOutliers.push({
        signal_key: `logic_fixture:${rec.file}:${rec.fixtures.largest_logic.name}`,
        file: rec.file,
        name: rec.fixtures.largest_logic.name,
        line: rec.fixtures.largest_logic.line,
        loc: rec.fixtures.largest_logic.loc,
        control_flow: rec.fixtures.largest_logic.control_flow,
        stratum: baseName,
        median: base.largest_logic_fixture_loc.median,
        p90: base.largest_logic_fixture_loc.p90,
      });
    } else if (rec.fixtures.logic_loc > totalLogicThreshold) {
      logicFixtureOutliers.push({
        signal_key: `logic_fixture:${rec.file}:total`,
        file: rec.file,
        name: null,
        line: null,
        loc: rec.fixtures.logic_loc,
        control_flow: null,
        stratum: baseName,
        median: base.local_logic_fixture_loc.median,
        p90: base.local_logic_fixture_loc.p90,
      });
    }

    const GENERIC_BDD_STARTERS = new Set([
      "shows", "renders", "handles", "returns", "displays", "allows", "should", "does", "when", "with", "for", "the",
    ]);
    const smallByTargetAndStem = new Map();
    const tinyByTarget = new Map();
    const leadingStem = (raw) => {
      const cleaned = String(raw || "")
        .trim()
        .replace(/^test(?:[_ ]+|(?=[A-Z]))/i, "")
        .replace(/([a-z])([A-Z])/g, "$1_$2")
        .toLowerCase();
      const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
      if (tokens.length < 2 || tokens[0].length < 3 || GENERIC_BDD_STARTERS.has(tokens[0])) return null;
      return tokens[0];
    };
    for (const tc of rec.tests) {
      for (const sh of tc.fixtures.shared) scopedSharedFixtures.add(sh);
      if (tc.verifications.total === 0 && !/^(?:Benchmark|Fuzz)/.test(tc.name)) {
        zeroVerificationTests.push({ signal_key: `zero_verify:${rec.file}:${tc.name}`, test_id: tc.id, file: rec.file, name: tc.name, line: tc.line, loc: tc.loc });
      } else if (!tc.has_loop) {
        const interRatio = tc.verifications.total > 0 ? tc.verifications.interaction / tc.verifications.total : 0;
        if (tc.verifications.interaction >= 1 && tc.verifications.state === 0) {
          interactionHeavyTests.push({
            signal_key: `interaction_heavy:${rec.file}:${tc.name}`,
            test_id: tc.id,
            file: rec.file,
            name: tc.name,
            line: tc.line,
            loc: tc.loc,
            kind: "interaction_only",
            interaction_assertions: tc.verifications.interaction,
            state_assertions: 0,
            interaction_ratio: 1,
          });
        } else if (tc.verifications.interaction >= 2 && interRatio >= 0.6) {
          interactionHeavyTests.push({
            signal_key: `interaction_heavy:${rec.file}:${tc.name}`,
            test_id: tc.id,
            file: rec.file,
            name: tc.name,
            line: tc.line,
            loc: tc.loc,
            kind: "interaction_dominated",
            interaction_assertions: tc.verifications.interaction,
            state_assertions: tc.verifications.state,
            interaction_ratio: Number(interRatio.toFixed(2)),
          });
        }
      }
      if (tc.exercises.calls.length === 0) {
        zeroExerciseTests.push({
          signal_key: `zero_exercise:${rec.file}:${tc.name}`,
          test_id: tc.id,
          file: rec.file,
          name: tc.name,
          line: tc.line,
          loc: tc.loc,
          file_imports_prod: rec._has_prod_imports,
        });
      }
      if (tc.exercises.modules.length > modThreshold) {
        scopeOutliers.push({
          signal_key: `scope:${rec.file}:${tc.name}`,
          test_id: tc.id,
          file: rec.file,
          name: tc.name,
          line: tc.line,
          prod_modules_count: tc.exercises.modules.length,
          prod_modules: tc.exercises.modules,
          stratum: baseName,
          median: base.prod_modules_per_test.median,
          p90: base.prod_modules_per_test.p90,
        });
      }
      if (tc.has_loop) {
        if (tc.loc > Math.max(base.test_loc.p90 * 3, 250) && tc.verifications.total > 10) {
          sizeOutliers.push({
            signal_key: `size:${rec.file}:${tc.name}`,
            test_id: tc.id,
            file: rec.file,
            name: tc.name,
            line: tc.line,
            loc: tc.loc,
            has_loop: true,
            stratum: baseName,
            median: base.test_loc.median,
            p90: base.test_loc.p90,
          });
        }
      } else {
        if (tc.verifications.total > 0 && tc.loc >= 30 && tc.lines_per_assertion > lpaThreshold) {
          sparseVerificationOutliers.push({
            signal_key: `sparse_verify:${rec.file}:${tc.name}`,
            test_id: tc.id,
            file: rec.file,
            name: tc.name,
            line: tc.line,
            lines_per_assertion: tc.lines_per_assertion,
            loc: tc.loc,
            stratum: baseName,
            median: base.lines_per_assertion.median,
            p90: base.lines_per_assertion.p90,
          });
        }
        if (tc.loc > locThreshold) {
          sizeOutliers.push({
            signal_key: `size:${rec.file}:${tc.name}`,
            test_id: tc.id,
            file: rec.file,
            name: tc.name,
            line: tc.line,
            loc: tc.loc,
            has_loop: false,
            stratum: baseName,
            median: base.test_loc.median,
            p90: base.test_loc.p90,
          });
        }
        if (tc.exercises.calls.length >= 1 && tc.exercises.calls.length <= 4) {
          const targetSig = tc.exercises.calls.join("+");
          if (tc.loc <= 35) {
            const stem = leadingStem(tc.name);
            if (stem) {
              const key = `${targetSig}::${stem}`;
              const list = smallByTargetAndStem.get(key) || [];
              list.push({ id: tc.id, name: tc.name });
              smallByTargetAndStem.set(key, list);
            }
          }
          if (tc.loc <= 15 && tc.verifications.total <= 2) {
            const list = tinyByTarget.get(targetSig) || [];
            list.push({ id: tc.id, name: tc.name });
            tinyByTarget.set(targetSig, list);
          }
        }
      }
    }

    // 1. Structural body-similarity clustering within file (catches BDD/multi-call/multi-line repetitive tests)
    const claimedByStructuralTable = new Set();
    const structPool = rec.tests
      .filter((tc) => !tc.has_loop && tc.loc <= 60 && sketchByTestId.has(tc.id))
      .map((tc) => ({
        ...tc,
        ...sketchByTestId.get(tc.id),
      }));
    const structClusters = clusterSimilarItems(structPool, {
      minSimilarity: 0.55,
      minTokens: 12,
      maxLengthRatio: 2.2,
      minSharedShingles: 3,
      maxPostingLen: 80,
    });
    for (const cl of structClusters) {
      if (cl.members.length < 3) continue;
      const members = [...cl.members].sort((a, b) => a.line - b.line);
      for (const m of members) claimedByStructuralTable.add(m.id);
      const callFreq = new Map();
      for (const m of members) {
        for (const c of m.exercises.calls) callFreq.set(c, (callFreq.get(c) || 0) + 1);
      }
      const sharedCalls = [...callFreq.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([c]) => c);
      tableDrivenCandidates.push({
        signal_key: `table_cand:${rec.file}:struct:${members[0].line}`,
        file: rec.file,
        reason: "similar_structure",
        similarity: cl.similarity,
        prod_calls: sharedCalls.slice(0, 6),
        stem: null,
        count: members.length,
        test_ids: members.map((x) => x.id),
        tests: members.map((x) => x.name),
      });
    }

    // 2. Complement: short tests sharing exact exercised targets (catches 1-5 LOC tests below shingle threshold)
    const seenTableTargets = new Set();
    for (const [key, items] of smallByTargetAndStem.entries()) {
      const unclaimed = items.filter((x) => !claimedByStructuralTable.has(x.id));
      if (unclaimed.length >= 3) {
        const [targetSig, stem] = key.split("::");
        seenTableTargets.add(targetSig);
        tableDrivenCandidates.push({
          signal_key: `table_cand:${rec.file}:${targetSig}`,
          file: rec.file,
          reason: "shared_target_and_stem",
          prod_calls: targetSig.split("+"),
          stem,
          count: unclaimed.length,
          test_ids: unclaimed.map((x) => x.id),
          tests: unclaimed.map((x) => x.name),
        });
      }
    }
    for (const [targetSig, items] of tinyByTarget.entries()) {
      const unclaimed = items.filter((x) => !claimedByStructuralTable.has(x.id));
      if (unclaimed.length >= 4 && !seenTableTargets.has(targetSig)) {
        tableDrivenCandidates.push({
          signal_key: `table_cand:${rec.file}:${targetSig}`,
          file: rec.file,
          reason: "shared_target",
          prod_calls: targetSig.split("+"),
          stem: null,
          count: unclaimed.length,
          test_ids: unclaimed.map((x) => x.id),
          tests: unclaimed.map((x) => x.name),
        });
      }
    }

    // File-level reference index back into test_graph.tests (suite setup, fixtures, doubles, test_ids)
    testFileReports.push({
      file: rec.file,
      language: rec.language,
      kind: rec.kind,
      stratum: baseName,
      test_loc: rec.test_loc,
      test_ids: rec.tests.map((t) => t.id),
      exercises: rec.exercises,
      fixtures: { ...rec.fixtures, unused: unusedInFile },
      doubles: rec.doubles,
      shared_state_hygiene: rec.shared_state_hygiene,
    });
  }

  // Repo-wide double duplication touching scope (scoped per language)
  const duplicateInterfaceDoubles = [];
  for (const [ifaceKey, list] of doublesByInterface.entries()) {
    if (list.length < 2 || !list.some((item) => scopedSet.has(item.file))) continue;
    const iface = ifaceKey.split("::").slice(1).join("::");
    const distinct = new Map();
    for (const item of list) {
      const k = `${item.file}::${item.type}`;
      if (!distinct.has(k)) distinct.set(k, { file: item.file, type: item.type, line: item.line, loc: item.loc });
    }
    if (distinct.size >= 2) {
      duplicateInterfaceDoubles.push({
        signal_key: `dup_iface:${list[0].language}:${iface}`,
        interface: iface,
        language: list[0].language,
        count: distinct.size,
        implementations: [...distinct.values()].sort((a, b) => a.file.localeCompare(b.file) || a.type.localeCompare(b.type)),
      });
    }
  }
  duplicateInterfaceDoubles.sort((a, b) => b.count - a.count || a.interface.localeCompare(b.interface));

  const repeatedModuleDoubles = [];
  for (const [target, fileSet] of doublesByTarget.entries()) {
    const arr = [...fileSet].sort();
    if (arr.length >= 3 && arr.some((f) => scopedSet.has(f))) {
      repeatedModuleDoubles.push({ signal_key: `rep_mod:${target}`, target, count: arr.length, files: arr });
    }
  }
  repeatedModuleDoubles.sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));

  // Redeclared non-generated fixtures touching scope (high-recall: scoped per language, importable shared or >= 2 files)
  const redeclaredFixtures = [];
  for (const [, decls] of fixtureDeclFilesByName.entries()) {
    const testArr = [...decls.tests];
    if (!testArr.some((f) => scopedSet.has(f))) continue;
    const sharedArr = [...decls.shared];
    const allFiles = [...new Set([...sharedArr, ...testArr])].sort();
    if (sharedArr.length > 0 || allFiles.length >= 2) {
      redeclaredFixtures.push({
        signal_key: `redecl_fixture:${decls.language}:${decls.symbol}`,
        symbol: decls.symbol,
        language: decls.language,
        in_shared_fixtures: sharedArr.length > 0,
        count: allFiles.length,
        files: allFiles,
      });
    }
  }
  redeclaredFixtures.sort((a, b) => Number(b.in_shared_fixtures) - Number(a.in_shared_fixtures) || b.count - a.count || a.symbol.localeCompare(b.symbol));

  // Repo-wide structurally similar fixtures/helpers/harnesses touching scope (catches differently-named duplicates)
  const similarFixtures = [];
  for (const [lang, items] of repoFixturesForSimilarity.entries()) {
    const clusters = clusterSimilarItems(items, {
      minSimilarity: 0.55,
      minTokens: 16,
      maxLengthRatio: 2.5,
      minSharedShingles: 4,
      canPair: (a, b) => a.file !== b.file || (a.loc >= 10 && b.loc >= 10),
    });
    for (const cl of clusters) {
      if (!cl.members.some((m) => scopedSet.has(m.file))) continue;
      const members = [...cl.members].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
      const distinctNames = new Set(members.map((m) => m.name));
      const allNonDouble = members.every((m) => m.item_kind !== "interface_double");
      // Skip clusters already fully represented by exact-name redeclared_fixtures or duplicate_interface_doubles
      if (allNonDouble && distinctNames.size === 1) continue;
      const ifaces = new Set(members.map((m) => m.interface_name).filter(Boolean));
      if (members.every((m) => m.item_kind === "interface_double") && ifaces.size === 1) continue;
      const distinctFiles = [...new Set(members.map((m) => m.file))].sort();
      similarFixtures.push({
        signal_key: `similar_fixture:${lang}:${members[0].file}:${members[0].name}`,
        language: lang,
        similarity: cl.similarity,
        count: members.length,
        files: distinctFiles,
        members: members.map((m) => ({
          file: m.file,
          name: m.name,
          kind: m.item_kind,
          line: m.line,
          loc: m.loc,
        })),
      });
    }
  }
  similarFixtures.sort((a, b) => b.count - a.count || b.similarity - a.similarity || a.signal_key.localeCompare(b.signal_key));

  // Repo-wide cross-file near-duplicate tests touching scope
  const nearDuplicateTests = [];
  for (const [lang, items] of repoTestsForSimilarity.entries()) {
    const clusters = clusterSimilarItems(items, {
      minSimilarity: 0.7,
      minTokens: 20,
      maxLengthRatio: 2.0,
      minSharedShingles: 5,
      canPair: (a, b) => a.file !== b.file,
    });
    for (const cl of clusters) {
      if (!cl.members.some((m) => scopedSet.has(m.file))) continue;
      const members = [...cl.members].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
      const distinctFiles = [...new Set(members.map((m) => m.file))].sort();
      if (distinctFiles.length < 2) continue;
      nearDuplicateTests.push({
        signal_key: `dup_test:${lang}:${members[0].file}:${members[0].name}`,
        language: lang,
        similarity: cl.similarity,
        count: members.length,
        files: distinctFiles,
        tests: members.map((m) => ({
          test_id: m.id,
          file: m.file,
          name: m.name,
          line: m.line,
          loc: m.loc,
        })),
      });
    }
  }
  nearDuplicateTests.sort((a, b) => b.count - a.count || b.similarity - a.similarity || a.signal_key.localeCompare(b.signal_key));

  // Repo-wide cross-file EXERCISES behavioral overlap (unit + integration or multi-suite symbol overlap)
  const overlappingProdTargets = [];
  for (const [prodFile, byTestFile] of prodExercisedByTests.entries()) {
    if (byTestFile.size < 2) continue;
    const testEntries = [...byTestFile.entries()].sort(([a], [b]) => a.localeCompare(b));
    const touchesScope = scopedSet.has(prodFile) || testEntries.some(([tf]) => scopedSet.has(tf));
    if (!touchesScope) continue;
    const hasInline = testEntries.some(([, info]) => info.kind === "inline_tests");
    const hasExternal = testEntries.some(([, info]) => info.kind === "test_file");
    const hasUnitAndIntegration = hasInline && hasExternal;

    const symFreq = new Map();
    for (const [, info] of testEntries) {
      for (const s of info.symbols) symFreq.set(s, (symFreq.get(s) || 0) + 1);
    }
    const sharedSymbols = [...symFreq.entries()]
      .filter(([, cnt]) => cnt >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([s]) => s);

    if (hasUnitAndIntegration || (sharedSymbols.length >= 2 && byTestFile.size <= 8)) {
      overlappingProdTargets.push({
        signal_key: `prod_overlap:${prodFile}`,
        file: prodFile,
        overlap_kind: hasUnitAndIntegration ? "unit_and_integration" : "multi_suite",
        test_file_count: byTestFile.size,
        files: [...new Set([prodFile, ...testEntries.map(([tf]) => tf)])].sort(),
        test_files: testEntries.map(([tf, info]) => ({
          file: tf,
          kind: info.kind,
          symbols: [...info.symbols].sort(),
        })),
        shared_symbols: sharedSymbols,
      });
    }
  }
  overlappingProdTargets.sort(
    (a, b) =>
      Number(b.overlap_kind === "unit_and_integration") - Number(a.overlap_kind === "unit_and_integration") ||
      b.shared_symbols.length - a.shared_symbols.length ||
      b.test_file_count - a.test_file_count ||
      a.file.localeCompare(b.file),
  );

  // Transitive 2-hop CALLS_PROD reachability
  const { reached: reachedProdKeys, callsProdEdges } = propagateProdCalls(calledProdKeysRepo, files, prodByName, pkgRoots);
  edgeCounts.calls_prod = callsProdEdges;
  for (const k of reachedProdKeys) testedProdFilesRepo.add(k.split("::")[0]);

  const untestedProdFiles = [];
  const uncalledProdSymbols = [];
  for (const rel of scopedFiles) {
    const node = files[rel];
    if (!node || node.generated || (node.kind !== "prod" && node.kind !== "inline_tests")) continue;
    if (node.kind === "prod" && node.prod_loc >= 15 && !testedProdFilesRepo.has(rel)) {
      untestedProdFiles.push({
        signal_key: `untested_file:${rel}`,
        file: rel,
        language: node.language,
        module: node.module,
        prod_loc: node.prod_loc,
      });
    }
    const includePrivate = isBinaryEntrypointFile(rel, node);
    for (const sym of node.prod_symbols || []) {
      if (sym.kind !== "fn" || sym.name.length < 4 || sym.loc < 8) continue;
      if (sym.name === "main" || sym.name === "init" || sym.name.startsWith("_")) continue;
      if (!sym.pub && !includePrivate) continue;
      if (!reachedProdKeys.has(`${rel}::${sym.name}`)) {
        uncalledProdSymbols.push({
          signal_key: `uncalled_sym:${rel}:${sym.name}`,
          file: rel,
          name: sym.name,
          line: sym.line,
          loc: sym.loc,
        });
      }
    }
  }

  // Zero-fan-in orphaned shared test helpers across repo (test_helper files touching scope)
  const testRefsByLang = new Map();
  const helperCallsByLangAndFile = new Map();
  for (const [rel, node] of Object.entries(files)) {
    if (node.kind === "test_file" || node.kind === "inline_tests") {
      let refSet = testRefsByLang.get(node.language);
      if (!refSet) {
        refSet = new Set();
        testRefsByLang.set(node.language, refSet);
      }
      for (const tok of node.file_refs || []) refSet.add(tok);
    } else if (node.kind === "test_helper") {
      let byFile = helperCallsByLangAndFile.get(node.language);
      if (!byFile) {
        byFile = new Map();
        helperCallsByLangAndFile.set(node.language, byFile);
      }
      const calls = new Set(node.file_refs || []);
      for (const f of node.fixtures || []) {
        for (const tok of f.calls || []) {
          const bare = tok.includes("::") ? tok.split("::").pop() : tok;
          if (bare) calls.add(bare);
        }
      }
      byFile.set(rel, calls);
    }
  }

  const unusedSharedFixtures = [];
  for (const rel of scopedFiles) {
    const node = files[rel];
    if (!node || node.generated || node.kind !== "test_helper") continue;
    const langTestRefs = testRefsByLang.get(node.language) || new Set();
    const otherHelpers = helperCallsByLangAndFile.get(node.language) || new Map();
    for (const f of node.fixtures || []) {
      if (f.kind !== "fn" || f.is_method || f.loc < 3 || f.name.length < 4) continue;
      if (FRAMEWORK_HELPER_SKIP.has(f.name) || f.used_outside_def) continue;
      const key = `${rel}::${f.name}`;
      if ((sharedFixtureFanIn.get(key) || 0) > 0 || siblingFixturesCalled.has(key)) continue;
      if (langTestRefs.has(f.name)) continue;
      let calledByOtherHelper = false;
      for (const [otherRel, callSet] of otherHelpers.entries()) {
        if (otherRel !== rel && callSet.has(f.name)) {
          calledByOtherHelper = true;
          break;
        }
      }
      if (calledByOtherHelper) continue;
      unusedSharedFixtures.push({
        signal_key: `unused_shared_fixture:${rel}:${f.name}`,
        file: rel,
        language: node.language,
        name: f.name,
        line: f.line,
        loc: f.loc,
        files: [rel],
      });
    }
  }

  const sharedFixtureFanInList = [...scopedSharedFixtures]
    .map((fixture) => ({ fixture, fan_in: sharedFixtureFanIn.get(fixture) || 1 }))
    .sort((a, b) => b.fan_in - a.fan_in || a.fixture.localeCompare(b.fixture));

  const totalEdges =
    edgeCounts.exercises +
    edgeCounts.calls_prod +
    edgeCounts.uses_fixture +
    edgeCounts.doubles +
    edgeCounts.verifies +
    edgeCounts.touches_resource;

  const filteredLeads = {
    verification: {
      zero_verification_tests: filterAnnotated(zeroVerificationTests.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)),
      interaction_heavy_tests: filterAnnotated(interactionHeavyTests.sort((a, b) => b.interaction_ratio - a.interaction_ratio || a.file.localeCompare(b.file) || a.line - b.line)),
      sparse_verification_outliers: filterAnnotated(sparseVerificationOutliers.sort((a, b) => b.lines_per_assertion - a.lines_per_assertion)),
    },
    isolation_and_doubles: {
      duplicate_interface_doubles: filterAnnotated(duplicateInterfaceDoubles),
      repeated_module_doubles: filterAnnotated(repeatedModuleDoubles),
      heavy_double_outliers: filterAnnotated(heavyDoubleOutliers.sort((a, b) => b.doubles - a.doubles)),
      unreached_doubles: filterAnnotated(unreachedDoubles.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)),
      unreset_shared_state: filterAnnotated(unresetSharedState.sort((a, b) => a.file.localeCompare(b.file))),
      unpaired_env_mutations: filterAnnotated(unpairedEnvMutations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)),
      resource_exposures: filterAnnotated(resourceExposures.sort((a, b) => b.total - a.total || a.file.localeCompare(b.file) || a.line - b.line)),
    },
    fixtures_and_scope: {
      logic_fixture_outliers: filterAnnotated(logicFixtureOutliers.sort((a, b) => b.loc - a.loc)),
      unused_local_fixtures: filterAnnotated(unusedLocalFixtures.sort((a, b) => b.loc - a.loc)),
      unused_shared_fixtures: filterAnnotated(unusedSharedFixtures.sort((a, b) => b.loc - a.loc || a.file.localeCompare(b.file) || a.line - b.line)),
      redeclared_fixtures: filterAnnotated(redeclaredFixtures),
      similar_fixtures: filterAnnotated(similarFixtures),
      near_duplicate_tests: filterAnnotated(nearDuplicateTests),
      overlapping_prod_targets: filterAnnotated(overlappingProdTargets),
      scope_outliers: filterAnnotated(scopeOutliers.sort((a, b) => b.prod_modules_count - a.prod_modules_count)),
      size_outliers: filterAnnotated(sizeOutliers.sort((a, b) => b.loc - a.loc)),
      conditional_test_logic: filterAnnotated(conditionalTestLogic.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)),
      chained_test_scenarios: filterAnnotated(chainedTestScenarios.sort((a, b) => b.unmount_count - a.unmount_count || a.file.localeCompare(b.file) || a.line - b.line)),
      table_driven_candidates: filterAnnotated(tableDrivenCandidates.sort((a, b) => b.count - a.count)),
      shared_fixture_fan_in: sharedFixtureFanInList,
    },
    reachability: {
      zero_exercise_tests: filterAnnotated(zeroExerciseTests.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)),
      untested_prod_files: hasCoverage ? [] : filterAnnotated(untestedProdFiles.sort((a, b) => b.prod_loc - a.prod_loc)),
      uncalled_prod_symbols: hasCoverage ? [] : filterAnnotated(uncalledProdSymbols.sort((a, b) => b.loc - a.loc)),
      ...(coverageOverlay
        ? {
            uncovered_prod_files: filterAnnotated(coverageOverlay.uncoveredProdFiles),
            uncovered_prod_symbols: filterAnnotated(coverageOverlay.uncoveredProdSymbols),
          }
        : {}),
    },
  };

  // Primary test-granularity list + file-level reference index (whole-scope, unsharded)
  const sortedTests = allTestNodes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const sortedTestFiles = testFileReports.sort((a, b) => a.file.localeCompare(b.file));

  return {
    schema: GRAPH_SCHEMA,
    summary: {
      files_indexed: graph.stats.files_indexed,
      prod_symbols: totalProdSymbols,
      test_cases: totalTestCases,
      fixtures: totalFixtures,
      test_doubles: totalTestDoubles,
      annotated_benign: annotatedBenign.length,
      edges: { ...edgeCounts, total: totalEdges },
    },
    ...(coverageOverlay ? { coverage_overlay: coverageOverlay.summary } : {}),
    baselines: usedBaselines,
    tests: sortedTests,
    test_files: sortedTestFiles,
    leads: filteredLeads,
    annotated_benign: annotatedBenign,
  };
}
