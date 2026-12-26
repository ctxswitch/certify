/**
 * Incremental 13-language Test Relationship Graph builder & manifest-aware package discovery.
 * Re-exports projectTestGraph from graph_project.mjs.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadGraph, saveGraph } from "../core/graph_store.mjs";
import {
  isGoTestLibraryContent,
  isTestFilePath,
  isTestHelperPath,
  languageForFile,
  SKIP_DIRS,
  splitInlineTests,
  walkRepoFiles,
} from "./files.mjs";
import {
  extractInterfaceImpls,
  extractModuleImports,
  extractSpannedSymbols,
  extractTestCasesWithCalls,
} from "./graph_extract.mjs";

export { packageRootForFile, projectTestGraph } from "./graph_project.mjs";

const MANIFEST_FILES = new Set([
  "go.mod",
  "Cargo.toml",
  "package.json",
  "pyproject.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Package.swift",
  "composer.json",
  "build.zig",
]);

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

/**
 * Discover sub-package manifest roots (e.g. `cli/`, `services/api/`, `crates/agent/`, `ui/`)
 * up to depth 3 so cross-module boundaries come from real project manifests rather than guesses.
 */
export function discoverPackageRoots(cfg) {
  const roots = new Set();
  const scan = (dir, relPrefix, depth) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let hasManifest = false;
    for (const ent of entries) {
      if (ent.isFile() && (MANIFEST_FILES.has(ent.name) || ent.name.endsWith(".csproj"))) {
        hasManifest = true;
      }
    }
    if (hasManifest && relPrefix) {
      roots.add(`${relPrefix}/`);
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
      const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (cfg.isIgnored(nextRel)) continue;
      scan(path.join(dir, ent.name), nextRel, depth + 1);
    }
  };
  scan(cfg.repoRoot, "", 0);
  return [...roots].sort();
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
  const dir = path.posix.dirname(norm);
  if (dir && dir !== ".") return dir;
  return norm.replace(/\.[^.]+$/, "");
}

function extractFileNode(cfg, relPath) {
  const language = languageForFile(relPath);
  if (!language) return null;
  const abs = path.join(cfg.repoRoot, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;

  const text = fs.readFileSync(abs, "utf8");
  const hash = sha256(text);
  const pathIsTest = isTestFilePath(relPath, cfg);
  const pathIsHelper = isTestHelperPath(relPath, cfg) || (!pathIsTest && isGoTestLibraryContent(text, language));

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

  // Reclassify Go `*_test.go` files with 0 Test* functions and declared helpers/mocks as test_helper
  if (
    kind === "test_file" &&
    language === "go" &&
    testCases.length === 0 &&
    !/\bfunc\s+TestMain\s*\(/.test(text) &&
    (helpers.length > 0 || interfaceImpls.length > 0)
  ) {
    kind = "test_helper";
  }

  return {
    hash,
    language,
    kind,
    is_main_pkg: language === "go" && /^\s*package\s+main\b/m.test(prodText),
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
      assertions: h.assertions || 0,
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
  const packageRoots = discoverPackageRoots(cfg);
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
    package_roots: packageRoots,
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
