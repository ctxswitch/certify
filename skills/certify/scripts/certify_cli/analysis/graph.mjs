/**
 * Incremental SHA-256 builder for the 5-node, 6-edge Test Relationship Graph.
 * Persists cached raw file nodes to .certify/graph.json via cli-core/graph_store.mjs.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadGraph, saveGraph } from "../core/graph_store.mjs";
import {
  extractIdentifierTokens,
  extractInterfaceDoubles,
  extractModuleDoubles,
  extractModuleImports,
  extractSpannedSymbols,
  extractTestCases,
} from "./extract.mjs";
import {
  isGeneratedCode,
  isGoTestLibraryContent,
  isTestFilePath,
  isTestHelperPath,
  languageForFile,
  SKIP_DIRS,
  splitInlineTests,
  walkRepoFiles,
} from "./files.mjs";
import { extractResourceTouches } from "./resources.mjs";
import { countTestCaseDeclarations } from "./spans.mjs";
import {
  extractAllImportSpecs,
  extractDeclaredMockHandles,
  extractModuleDoubleDetails,
  extractPerTestSmells,
  extractSharedStateHygiene,
  extractUnpairedEnvMutations,
} from "./hygiene.mjs";

export { packageRootForFile, projectTestGraph } from "./query.mjs";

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

function isReferencedOutsideSpan(text, name, startLine, endLine) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}\\b`);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    if (lineNo >= startLine && lineNo <= endLine) continue;
    if (re.test(lines[i])) return true;
  }
  return false;
}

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
    if (hasManifest && relPrefix) roots.add(`${relPrefix}/`);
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
      const seg = crateM[2].replace(/\.rs$/, "").split("/")[0];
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
  const generated = isGeneratedCode(text);
  const pathIsTest = isTestFilePath(relPath, cfg);
  const pathIsHelper = isTestHelperPath(relPath, cfg) || (!pathIsTest && isGoTestLibraryContent(text, language));

  let kind = "prod";
  let prodText = text;
  let testText = "";

  if (pathIsHelper) {
    const cases = extractTestCases(text, language);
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
  const allImportSpecs = extractAllImportSpecs(text, language);
  const prodSymbols = prodText ? extractSpannedSymbols(prodText, language) : [];
  const testCases = testText && kind !== "test_helper" ? extractTestCases(testText, language) : [];
  const interfaceDoubles = testText ? extractInterfaceDoubles(testText, language) : [];
  const skipRanges = [
    ...testCases.map((tc) => ({ start: tc.line, end: tc.end_line })),
    ...interfaceDoubles.map((im) => ({ start: im.line, end: im.end_line })),
  ];
  const fixtures = testText
    ? extractSpannedSymbols(testText, language, { skipLineRanges: skipRanges, includeSketches: true })
    : [];

  if (
    kind === "test_file" &&
    language === "go" &&
    testCases.length === 0 &&
    !/\bfunc\s+TestMain\s*\(/.test(text) &&
    (fixtures.length > 0 || interfaceDoubles.length > 0)
  ) {
    kind = "test_helper";
  }

  const moduleDoubles = testText ? extractModuleDoubles(testText, language) : [];
  const moduleDoubleDetails = testText ? extractModuleDoubleDetails(testText, language) : [];
  const declaredMockHandles =
    testText && kind !== "test_helper" ? extractDeclaredMockHandles(testText, language, testCases) : [];
  // Extract resource touches strictly from non-test setup/helper lines (test cases hold their own tc.resources)
  let setupResources = null;
  if (testText && kind !== "test_helper") {
    const setupLines = testText.split(/\r?\n/);
    for (const tc of testCases) {
      for (let ln = tc.line - 1; ln <= Math.min(tc.end_line - 1, setupLines.length - 1); ln += 1) {
        setupLines[ln] = "";
      }
    }
    setupResources = extractResourceTouches(setupLines.join("\n"), language);
  }
  const sharedStateHygiene =
    testText && kind !== "test_helper" ? extractSharedStateHygiene(testText, language, testCases) : null;
  const unpairedEnvMutations =
    testText && kind !== "test_helper" ? extractUnpairedEnvMutations(testText, language, testCases) : [];
  const testSmells =
    testText && kind !== "test_helper" ? extractPerTestSmells(testText, language, testCases) : [];
  const packagePrivateHelper = kind === "test_helper" && language === "go" && /_test\.go$/i.test(relPath);
  const fileRefs = testText && kind !== "test_helper" ? extractIdentifierTokens(testText) : [];

  return {
    hash,
    language,
    kind,
    generated,
    package_private: packagePrivateHelper,
    is_main_pkg: language === "go" && /^\s*package\s+main\b/m.test(prodText),
    module: prodText || kind === "test_helper" ? moduleKeyForProdFile(relPath, language) : "",
    prod_loc: prodText ? countNonEmptyLines(prodText) : 0,
    test_loc: testText ? countNonEmptyLines(testText) : 0,
    case_count:
      testText && kind !== "test_helper"
        ? Math.max(testCases.length, countTestCaseDeclarations(testText, language))
        : 0,
    imports,
    all_import_specs: allImportSpecs,
    file_refs: fileRefs,
    prod_symbols: prodSymbols.map((s) => ({
      name: s.name,
      kind: s.kind,
      pub: s.pub,
      is_method: Boolean(s.is_method),
      line: s.line,
      end_line: s.end_line || s.line + (s.loc || 1) - 1,
      loc: s.loc,
      control_flow: s.control_flow || 0,
      calls: generated ? [] : s.calls || [],
    })),
    test_cases: testCases,
    fixtures: fixtures.map((f) => ({
      name: f.name,
      kind: f.kind,
      is_method: Boolean(f.is_method),
      line: f.line,
      end_line: f.end_line,
      loc: f.loc,
      control_flow: f.control_flow || 0,
      fixture_kind: f.fixture_kind || "data",
      verifications: f.verifications || { state: 0, interaction: 0, total: 0 },
      calls: f.calls,
      used_outside_def:
        f.kind === "fn" && !f.is_method ? isReferencedOutsideSpan(text, f.name, f.line, f.end_line) : true,
      ...(f.token_count ? { token_count: f.token_count, shingles: f.shingles || [] } : {}),
    })),
    interface_doubles: interfaceDoubles,
    module_doubles: moduleDoubles,
    module_double_details: moduleDoubleDetails,
    declared_mock_handles: declaredMockHandles,
    setup_resources: setupResources,
    shared_state_hygiene: sharedStateHygiene,
    unpaired_env_mutations: unpairedEnvMutations,
    test_smells: testSmells,
  };
}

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
    annotations: cached?.annotations && typeof cached.annotations === "object" ? cached.annotations : {},
    stats: {
      files_indexed: Object.keys(files).length,
      reparsed,
    },
  };

  if (persist) saveGraph(cfg, graph);
  return graph;
}
