/**
 * Deterministic 13-language test footprint, repo-wide scaffolding symbol inventory,
 * and directional reliability / structure / redeclaration / mock signals.
 */

import fs from "node:fs";
import path from "node:path";
import {
  collectTargetFiles,
  isGeneratedCode,
  isGoTestLibraryContent,
  isTestFilePath,
  isTestHelperPath,
  languageForFile,
  splitInlineTests,
  walkRepoFiles,
} from "./files.mjs";
import { buildOrUpdateTestGraph, projectTestGraph } from "./graph.mjs";
import { scanReliabilitySignals } from "./reliability.mjs";
import {
  aggregateDoubleSignals,
  aggregateRedeclaredHelpers,
  extractDeclaredSymbols,
  extractTestDoubleTargets,
} from "./scaffolding.mjs";
import { scanStructureSignals } from "./spans.mjs";

const TEST_CASE_PATTERNS = {
  rust: [
    /#\[\s*(?:[\w:]+::)?test(?:\s*\([^)]*\))?\s*\]/g,
    /#\[\s*rstest(?:\s*\([^)]*\))?\s*\]/g,
    /#\[\s*test_case\s*\(/g,
  ],
  typescript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|each(?:\([^)]*\)|`)))?\s*\(/g,
  ],
  javascript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|each(?:\([^)]*\)|`)))?\s*\(/g,
  ],
  go: [
    /^\s*func\s+Test\w*\s*\(\s*\w+\s+\*testing\.T\s*\)/gm,
    /\bt\.Run\s*\(/g,
  ],
  python: [/^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm],
  java: [/@(?:Test|ParameterizedTest|RepeatedTest)\b/g],
  kotlin: [/@(?:Test|ParameterizedTest|RepeatedTest)\b/g, /^\s*(?:test|should|it)\s*\(\s*["']/gm],
  csharp: [/\[\s*(?:Fact|Theory|Test|TestMethod|TestCase)\b/g],
  c: [/\b(?:TEST|TEST_F|TEST_P|START_TEST)\s*\(/g, /^\s*(?:static\s+)?void\s+test_\w+\s*\(/gm],
  cpp: [/\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TEST_CASE|SCENARIO)\s*\(/g],
  ruby: [/^\s*(?:it|specify|example)\s+["']/gm, /^\s*def\s+test_\w+/gm, /^\s*test\s+["']/gm],
  php: [/^\s*(?:public\s+)?function\s+test\w*\s*\(/gm, /#\[\s*Test\s*\]/g, /\b(?:test|it)\s*\(\s*["']/g],
  swift: [/^\s*(?:override\s+)?func\s+test\w*\s*\(/gm, /@Test(?:\s*\([^)]*\))?\b/g],
  zig: [/^\s*test\s+(?:"[^"]*"\s*)?\{/gm],
};

function countNonEmptyLines(text) {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length > 0) count += 1;
  }
  return count;
}

function countMatches(text, patterns) {
  let total = 0;
  for (const re of patterns || []) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += m.length;
  }
  return total;
}

export function analyzeTestFile(repoRoot, relPath, cfg = null) {
  const language = languageForFile(relPath);
  if (!language) return null;
  const abs = path.join(repoRoot, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;

  const text = fs.readFileSync(abs, "utf8");
  const totalLoc = countNonEmptyLines(text);
  const pathIsTest = isTestFilePath(relPath, cfg);
  const generated = isGeneratedCode(text);
  const pathIsHelper = isTestHelperPath(relPath, cfg) || (!pathIsTest && isGoTestLibraryContent(text, language));

  if (pathIsHelper) {
    const casesInHelper = countMatches(text, TEST_CASE_PATTERNS[language]);
    if (
      pathIsTest &&
      casesInHelper > 0 &&
      !/(?:^|\/)(?:test_utils|test-utils|testutils|testutil|__mocks__)\//.test(relPath.toLowerCase())
    ) {
      return {
        relPath,
        language,
        kind: "test_file",
        generated,
        totalLoc,
        testLoc: totalLoc,
        prodLoc: 0,
        testCases: casesInHelper,
        testText: text,
      };
    }
    return {
      relPath,
      language,
      kind: "test_helper",
      generated,
      totalLoc,
      testLoc: totalLoc,
      prodLoc: 0,
      testCases: casesInHelper,
      testText: text,
    };
  }

  if (pathIsTest) {
    const cases = countMatches(text, TEST_CASE_PATTERNS[language]);
    // Go `*_test.go` files with 0 Test* functions are package-private fixtures/mocks/helpers
    if (language === "go" && cases === 0 && !/\bfunc\s+TestMain\s*\(/.test(text) && extractDeclaredSymbols(text, language).length > 0) {
      return {
        relPath,
        language,
        kind: "test_helper",
        generated,
        totalLoc,
        testLoc: totalLoc,
        prodLoc: 0,
        testCases: 0,
        testText: text,
      };
    }
    return {
      relPath,
      language,
      kind: "test_file",
      generated,
      totalLoc,
      testLoc: totalLoc,
      prodLoc: 0,
      testCases: cases,
      testText: text,
    };
  }

  if (language === "rust" || language === "zig") {
    const { prodText, testText } = splitInlineTests(text, language);
    if (testText) {
      const testLoc = countNonEmptyLines(testText);
      const prodLoc = countNonEmptyLines(prodText);
      return {
        relPath,
        language,
        kind: "inline_tests",
        generated,
        totalLoc,
        testLoc,
        prodLoc,
        testCases: countMatches(testText, TEST_CASE_PATTERNS[language]),
        testText,
      };
    }
  }

  return {
    relPath,
    language,
    kind: "prod",
    generated,
    totalLoc,
    testLoc: 0,
    prodLoc: totalLoc,
    testCases: 0,
    testText: "",
  };
}

function buildScaffoldingEntry(info) {
  return {
    file: info.relPath,
    language: info.language,
    loc: info.totalLoc,
    symbols: info.generated ? [] : extractDeclaredSymbols(info.testText, info.language).slice(0, 30),
  };
}

function collectRepoScaffolding(cfg) {
  const helpers = [];
  for (const rel of walkRepoFiles(cfg)) {
    const info = analyzeTestFile(cfg.repoRoot, rel, cfg);
    if (info && info.kind === "test_helper" && !info.generated) {
      helpers.push(buildScaffoldingEntry(info));
    }
  }
  return helpers;
}

export function measureFootprint(cfg, opts = {}) {
  const { files, scope } = collectTargetFiles(cfg, opts);
  const testFiles = [];
  const inlineTestFiles = [];
  const testHelperFiles = [];
  const prodFiles = [];
  const reliabilitySignals = [];
  const structureSignals = [];
  const testFileSymbolsByFile = new Map();
  const doubleTargetsByFile = new Map();
  const byLanguage = {};
  const bySuite = {};

  let totalTestLoc = 0;
  let totalProdLoc = 0;
  let totalCases = 0;

  for (const rel of files) {
    const info = analyzeTestFile(cfg.repoRoot, rel, cfg);
    if (!info) continue;

    const langBucket = (byLanguage[info.language] ??= {
      test_files: 0,
      inline_test_files: 0,
      test_helper_files: 0,
      prod_files: 0,
      test_cases: 0,
      test_loc: 0,
      prod_loc: 0,
    });

    const suite = cfg.suiteFor(rel);
    const suiteName = suite ? suite.name : "default";
    const suiteBucket = (bySuite[suiteName] ??= {
      test_files: [],
      inline_test_files: [],
      test_helper_files: [],
      prod_files: [],
      test_cases: 0,
      test_loc: 0,
      prod_loc: 0,
    });

    totalTestLoc += info.testLoc;
    totalProdLoc += info.prodLoc;
    totalCases += info.testCases;
    langBucket.test_loc += info.testLoc;
    langBucket.prod_loc += info.prodLoc;
    langBucket.test_cases += info.testCases;
    suiteBucket.test_loc += info.testLoc;
    suiteBucket.prod_loc += info.prodLoc;
    suiteBucket.test_cases += info.testCases;

    if (info.kind === "test_helper") {
      testHelperFiles.push(buildScaffoldingEntry(info));
      langBucket.test_helper_files += 1;
      suiteBucket.test_helper_files.push(rel);
      continue;
    }

    if (info.kind === "test_file" || info.kind === "inline_tests") {
      const relSig = scanReliabilitySignals(rel, info.testText, info.language);
      if (relSig) reliabilitySignals.push(relSig);

      const structSig = scanStructureSignals(rel, info.testText, info.language, info.kind);
      if (structSig) structureSignals.push(structSig);

      if (!info.generated) {
        const declared = extractDeclaredSymbols(info.testText, info.language);
        if (declared.length > 0) testFileSymbolsByFile.set(rel, declared);
      }

      const doubles = extractTestDoubleTargets(info.testText, info.language);
      if (doubles.length > 0) doubleTargetsByFile.set(rel, doubles);
    }

    if (info.kind === "test_file") {
      testFiles.push({
        file: rel,
        language: info.language,
        test_cases: info.testCases,
        test_loc: info.testLoc,
      });
      langBucket.test_files += 1;
      suiteBucket.test_files.push(rel);
    } else if (info.kind === "inline_tests") {
      inlineTestFiles.push({
        file: rel,
        language: info.language,
        test_cases: info.testCases,
        test_loc: info.testLoc,
        prod_loc: info.prodLoc,
      });
      langBucket.inline_test_files += 1;
      langBucket.prod_files += 1;
      suiteBucket.inline_test_files.push(rel);
      suiteBucket.prod_files.push(rel);
    } else {
      prodFiles.push(rel);
      langBucket.prod_files += 1;
      suiteBucket.prod_files.push(rel);
    }
  }

  const existingScaffolding = scope === "all" ? testHelperFiles : collectRepoScaffolding(cfg);
  const redeclaredHelpers = aggregateRedeclaredHelpers(existingScaffolding, testFileSymbolsByFile);
  const mockSignals = aggregateDoubleSignals(doubleTargetsByFile);

  let testGraph = null;
  if (opts.includeGraph !== false) {
    const graph = buildOrUpdateTestGraph(cfg, { persist: Boolean(opts.saveGraph) });
    testGraph = projectTestGraph(graph, files);
  }

  const out = {
    scope,
    files_scanned: files.length,
    test_file_count: testFiles.length,
    inline_test_file_count: inlineTestFiles.length,
    test_helper_file_count: testHelperFiles.length,
    prod_file_count: prodFiles.length,
    test_cases: totalCases,
    test_loc: totalTestLoc,
    prod_loc: totalProdLoc,
    test_to_prod_ratio: totalProdLoc > 0 ? Number((totalTestLoc / totalProdLoc).toFixed(2)) : null,
    by_language: byLanguage,
    by_suite: bySuite,
    test_files: testFiles,
    inline_test_files: inlineTestFiles,
    existing_scaffolding: existingScaffolding,
    reliability_signals: reliabilitySignals.sort((a, b) => a.file.localeCompare(b.file)),
    structure_signals: structureSignals.sort((a, b) => a.file.localeCompare(b.file)),
    redeclared_helpers: redeclaredHelpers,
    mock_signals: mockSignals,
  };
  if (testGraph) out.test_graph = testGraph;
  return out;
}
