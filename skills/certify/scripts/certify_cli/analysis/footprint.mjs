/**
 * Deterministic test footprint measurement and static reliability/signal heuristics across 13 languages.
 */

import fs from "node:fs";
import path from "node:path";
import { collectTargetFiles, isTestFilePath, isTestHelperPath, languageForFile, walkRepoFiles } from "./files.mjs";
import { aggregateDuplicatedHarnesses, aggregateRepeatedMocks, analyzeTestSprawl, extractHarnessSymbols } from "./sprawl.mjs";

const TEST_CASE_PATTERNS = {
  rust: [
    /#\[\s*(?:[\w:]+::)?test(?:\s*\([^)]*\))?\s*\]/g,
    /#\[\s*rstest(?:\s*\([^)]*\))?\s*\]/g,
  ],
  typescript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|each\([^)]*\)))?\s*\(/g,
  ],
  javascript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|each\([^)]*\)))?\s*\(/g,
  ],
  go: [
    /^\s*func\s+Test\w*\s*\(\s*\w+\s+\*testing\.T\s*\)/gm,
    /\bt\.Run\s*\(/g,
  ],
  python: [
    /^\s*(?:async\s+)?def\s+test_\w+\s*\(/gm,
  ],
  java: [
    /@(?:Test|ParameterizedTest|RepeatedTest)\b/g,
  ],
  kotlin: [
    /@(?:Test|ParameterizedTest|RepeatedTest)\b/g,
    /^\s*(?:test|should|it)\s*\(\s*["']/gm,
  ],
  csharp: [
    /\[\s*(?:Fact|Theory|Test|TestMethod|TestCase)\b/g,
  ],
  c: [
    /\b(?:TEST|TEST_F|TEST_P|START_TEST)\s*\(/g,
    /^\s*static\s+void\s+test_\w+\s*\(/gm,
    /^\s*void\s+test_\w+\s*\(/gm,
  ],
  cpp: [
    /\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TEST_CASE|SCENARIO)\s*\(/g,
  ],
  ruby: [
    /^\s*(?:it|specify|example)\s+["']/gm,
    /^\s*def\s+test_\w+/gm,
    /^\s*test\s+["']/gm,
  ],
  php: [
    /^\s*(?:public\s+)?function\s+test\w*\s*\(/gm,
    /#\[\s*Test\s*\]/g,
    /\b(?:test|it)\s*\(\s*["']/g,
  ],
  swift: [
    /^\s*(?:override\s+)?func\s+test\w*\s*\(/gm,
    /@Test(?:\s*\([^)]*\))?\b/g,
  ],
  zig: [
    /^\s*test\s+(?:"[^"]*"\s*)?\{/gm,
  ],
};

const SLEEP_PATTERN =
  /\b(?:sleep|usleep|nanosleep|setTimeout|Thread\.sleep|time\.Sleep|time\.sleep|tokio::time::sleep|std::thread::sleep|Task\.Delay)\s*\(/g;

const WALL_CLOCK_PATTERN =
  /\b(?:Date\.now|new\s+Date\(\)|SystemTime::now|Utc::now|Local::now|time\.Now|datetime\.now|Instant::now|Clock\.system|DateTime\.Now)\b/g;

const UNSEEDED_RANDOM_PATTERN =
  /\b(?:Math\.random|rand::random|random\.(?:random|randint|choice|uniform)|rand\.(?:Intn|Float64|Int)|Random\.rand)\s*\(/g;

const ENV_MUTATION_PATTERN =
  /\b(?:process\.env\.[A-Za-z_]\w*\s*=|process\.env\[[^\]]+\]\s*=|std::env::(?:set_var|remove_var)|os\.(?:Setenv|Unsetenv|putenv)|os\.environ\[[^\]]+\]\s*=|ENV\[[^\]]+\]\s*=)/g;

const FIXED_TEMP_PATH_PATTERN = /["'`]\/(?:tmp|var\/tmp)\/[A-Za-z0-9._/-]+["'`]/g;

const HARDCODED_PORT_PATTERN =
  /["'`](?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0):([1-9]\d{2,4})(?:\/|["'`])/g;

function countNonEmptyLines(text) {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length > 0) count += 1;
  }
  return count;
}

function extractInlineRustTestText(text) {
  const attrRe = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/g;
  const chunks = [];
  let match;
  while ((match = attrRe.exec(text)) !== null) {
    const start = match.index;
    let i = attrRe.lastIndex;
    let braceStart = -1;
    let semicolonEnd = -1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "{") {
        braceStart = i;
        break;
      }
      if (ch === ";") {
        semicolonEnd = i;
        break;
      }
      i += 1;
    }
    if (semicolonEnd !== -1 || braceStart === -1) continue;
    let depth = 0;
    let end = braceStart;
    for (let j = braceStart; j < text.length; j += 1) {
      if (text[j] === "{") depth += 1;
      else if (text[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    chunks.push(text.slice(start, end));
    attrRe.lastIndex = end;
  }
  return chunks.length > 0 ? chunks.join("\n") : null;
}

function extractInlineZigTestText(text) {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let inBlock = false;
  let depth = 0;
  for (const line of lines) {
    if (!inBlock && /^\s*test\s+(?:"[^"]*"\s*)?\{/.test(line)) {
      inBlock = true;
      depth = 0;
    }
    if (inBlock) {
      chunks.push(line);
      for (const ch of line) {
        if (ch === "{") depth += 1;
        else if (ch === "}") depth -= 1;
      }
      if (depth <= 0) inBlock = false;
    }
  }
  return chunks.length > 0 ? chunks.join("\n") : null;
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

export function analyzeTestFile(repoRoot, relPath) {
  const language = languageForFile(relPath);
  if (!language) return null;
  const abs = path.join(repoRoot, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;

  const text = fs.readFileSync(abs, "utf8");
  const totalLoc = countNonEmptyLines(text);
  const pathIsTest = isTestFilePath(relPath);
  const pathIsHelper = isTestHelperPath(relPath);

  let testText = null;
  let kind = "prod";

  if (pathIsHelper) {
    const casesInHelper = countMatches(text, TEST_CASE_PATTERNS[language]);
    if (pathIsTest && casesInHelper > 0 && !/(?:^|\/)(?:test_utils|test-utils|testutils|testutil|__mocks__)\//.test(relPath.toLowerCase())) {
      kind = "test_file";
      testText = text;
    } else {
      return {
        relPath,
        language,
        kind: "test_helper",
        totalLoc,
        testLoc: totalLoc,
        prodLoc: 0,
        testCases: casesInHelper,
        hints: null,
        sprawl: null,
        moduleMockTargets: [],
        harnessSymbols: extractHarnessSymbols(text),
      };
    }
  } else if (pathIsTest) {
    kind = "test_file";
    testText = text;
  } else if (language === "rust") {
    const inline = extractInlineRustTestText(text);
    if (inline) {
      kind = "inline_tests";
      testText = inline;
    }
  } else if (language === "zig") {
    const inline = extractInlineZigTestText(text);
    if (inline) {
      kind = "inline_tests";
      testText = inline;
    }
  }

  if (!testText) {
    return {
      relPath,
      language,
      kind,
      totalLoc,
      testLoc: 0,
      prodLoc: totalLoc,
      testCases: 0,
      hints: null,
      sprawl: null,
      moduleMockTargets: [],
      harnessSymbols: [],
    };
  }

  const testLoc = kind === "test_file" ? totalLoc : countNonEmptyLines(testText);
  const prodLoc = kind === "test_file" ? 0 : Math.max(0, totalLoc - testLoc);
  const testCases = countMatches(testText, TEST_CASE_PATTERNS[language]);
  const hints = {
    env_mutations: countMatches(testText, [ENV_MUTATION_PATTERN]),
    fixed_temp_paths: countMatches(testText, [FIXED_TEMP_PATH_PATTERN]),
    hardcoded_ports: countMatches(testText, [HARDCODED_PORT_PATTERN]),
    unseeded_random: countMatches(testText, [UNSEEDED_RANDOM_PATTERN]),
    sleep_calls: countMatches(testText, [SLEEP_PATTERN]),
    wall_clock_calls: countMatches(testText, [WALL_CLOCK_PATTERN]),
  };
  const hasHints = Object.values(hints).some((n) => n > 0);
  const { signal: sprawl, moduleMockTargets, harnessSymbols } = analyzeTestSprawl({
    relPath,
    language,
    kind,
    testText,
    testLoc,
  });

  return {
    relPath,
    language,
    kind,
    totalLoc,
    testLoc,
    prodLoc,
    testCases,
    hints: hasHints ? hints : null,
    sprawl,
    moduleMockTargets,
    harnessSymbols,
  };
}

function collectRepoScaffolding(cfg) {
  const helpers = [];
  for (const rel of walkRepoFiles(cfg)) {
    if (!isTestHelperPath(rel)) continue;
    const info = analyzeTestFile(cfg.repoRoot, rel);
    if (info && info.kind === "test_helper") {
      helpers.push({
        file: rel,
        language: info.language,
        loc: info.totalLoc,
        symbols: info.harnessSymbols,
      });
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
  const byLanguage = {};
  const bySuite = {};
  const reliabilitySignals = [];
  const sprawlSignals = [];
  const mockFilesByTarget = new Map();
  const harnessFilesBySymbol = new Map();

  let totalTestLoc = 0;
  let totalProdLoc = 0;
  let totalCases = 0;

  for (const rel of files) {
    const info = analyzeTestFile(cfg.repoRoot, rel);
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
      testHelperFiles.push({
        file: rel,
        language: info.language,
        loc: info.totalLoc,
      });
      langBucket.test_helper_files += 1;
      suiteBucket.test_helper_files.push(rel);
    } else if (info.kind === "test_file") {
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

    if (info.hints) {
      reliabilitySignals.push({
        file: rel,
        ...info.hints,
      });
    }
    if (info.sprawl) {
      sprawlSignals.push(info.sprawl);
    }
    for (const target of info.moduleMockTargets || []) {
      const list = mockFilesByTarget.get(target) || [];
      list.push(rel);
      mockFilesByTarget.set(target, list);
    }
    for (const sym of info.harnessSymbols || []) {
      const list = harnessFilesBySymbol.get(sym) || [];
      list.push(rel);
      harnessFilesBySymbol.set(sym, list);
    }
  }

  const existingScaffolding = scope === "all" ? testHelperFiles : collectRepoScaffolding(cfg);
  if (scope !== "all") {
    for (const helper of existingScaffolding) {
      for (const sym of helper.symbols || []) {
        const list = harnessFilesBySymbol.get(sym) || [];
        list.push(helper.file);
        harnessFilesBySymbol.set(sym, list);
      }
    }
  }

  return {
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
    existing_scaffolding: existingScaffolding.map(({ file, language, loc }) => ({ file, language, loc })),
    reliability_signals: reliabilitySignals,
    sprawl_signals: sprawlSignals,
    repeated_module_mocks: aggregateRepeatedMocks(mockFilesByTarget),
    duplicated_harnesses: aggregateDuplicatedHarnesses(harnessFilesBySymbol),
  };
}
