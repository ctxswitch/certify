/**
 * 13-language test scaffolding symbol inventory, exact helper redeclaration detection,
 * and repeated test-double signals. Emits directional signals — never verdicts.
 */

import { stripCommentsPreserveLines } from "./reliability.mjs";

const GENERIC_SKIP_NAMES = new Set([
  "main",
  "new",
  "default",
  "init",
  "initialize",
  "run",
  "get",
  "set",
  "len",
  "ok",
  "err",
  "from",
  "into",
  "clone",
  "fmt",
  "drop",
  "close",
  "dispose",
  "cleanup",
  "teardown",
  "beforeEach",
  "afterEach",
  "beforeAll",
  "afterAll",
  "setUp",
  "tearDown",
  "toString",
  "equals",
  "hashCode",
  "valueOf",
  "constructor",
  "describe",
  "context",
  "suite",
  "test",
  "it",
  "expect",
  "assert",
  "helper",
  "helpers",
]);

function isTestFunctionName(name) {
  return /^(?:test_|Test[A-Z_]|test[A-Z])/.test(name);
}

/**
 * Extract non-test declared helper function and type names across all 13 languages
 * using each language's actual declaration syntax (no domain-specific prefix lists).
 */
export function extractDeclaredSymbols(text, language) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const names = new Set();

  const add = (raw, { isType = false } = {}) => {
    const name = String(raw || "").trim();
    if (!name || name.length < 4) return;
    if (name.startsWith("_") || GENERIC_SKIP_NAMES.has(name)) return;
    if (!isType && isTestFunctionName(name)) return;
    names.add(name);
  };

  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (language === "rust") {
      // Skip functions immediately preceded by a #[test] / #[tokio::test] / #[rstest] attribute
      const prev = `${lines[i - 1] || ""} ${lines[i - 2] || ""}`;
      if (/#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case)\b/.test(prev)) continue;
      const fnM = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/);
      if (fnM) add(fnM[1]);
      const tyM = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) add(tyM[1], { isType: true });
    } else if (language === "typescript" || language === "javascript") {
      const fnM = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/);
      if (fnM) add(fnM[1]);
      const arrowM = line.match(
        /^\s*(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>/,
      );
      if (arrowM) add(arrowM[1]);
      const clsM = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:class|interface)\s+([A-Z][A-Za-z0-9_$]*)\b/);
      if (clsM) add(clsM[1], { isType: true });
    } else if (language === "go") {
      const fnM = line.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) add(fnM[1]);
      const tyM = line.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/);
      if (tyM) add(tyM[1], { isType: true });
    } else if (language === "python") {
      const fnM = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) add(fnM[1]);
      const clsM = line.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (clsM) add(clsM[1], { isType: true });
    } else if (language === "java" || language === "csharp") {
      const prev = lines[i - 1] || "";
      if (/@(?:Test|ParameterizedTest|RepeatedTest)\b|\[\s*(?:Fact|Theory|Test|TestMethod)\b/.test(prev)) continue;
      const tyM = line.match(/\b(?:class|interface|record|struct)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) add(tyM[1], { isType: true });
      const mM = line.match(/^\s*(?:(?:public|private|protected|internal|static|virtual|override|async|final|abstract)\s+)+[A-Za-z0-9_<>\[\]?,.\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (mM) add(mM[1]);
    } else if (language === "kotlin") {
      const prev = lines[i - 1] || "";
      if (/@(?:Test|ParameterizedTest|RepeatedTest)\b/.test(prev)) continue;
      const fnM = line.match(/^\s*(?:(?:public|private|internal|override|suspend|inline)\s+)*fun\s+(?:<[^>]+>\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) add(fnM[1]);
      const tyM = line.match(/\b(?:class|interface|object)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) add(tyM[1], { isType: true });
    } else if (language === "c" || language === "cpp") {
      const tyM = line.match(/^\s*(?:struct|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (tyM) add(tyM[1], { isType: true });
      const fnM = line.match(/^(?:static\s+|inline\s+|virtual\s+)?[A-Za-z_][A-Za-z0-9_:*&<>\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const\s*)?\{/);
      if (fnM) add(fnM[1]);
    } else if (language === "ruby") {
      const fnM = line.match(/^\s*def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_!?]*)\b/);
      if (fnM) add(fnM[1]);
      const clsM = line.match(/^\s*(?:class|module)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (clsM) add(clsM[1], { isType: true });
    } else if (language === "php") {
      const fnM = line.match(/^\s*(?:(?:public|private|protected|static|final)\s+)*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) add(fnM[1]);
      const clsM = line.match(/^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (clsM) add(clsM[1], { isType: true });
    } else if (language === "swift") {
      const prev = lines[i - 1] || "";
      if (/@Test\b/.test(prev)) continue;
      const fnM = line.match(/^\s*(?:(?:public|private|internal|fileprivate|static|override)\s+)*func\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/);
      if (fnM) add(fnM[1]);
      const tyM = line.match(/\b(?:class|struct|actor|protocol|enum)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) add(tyM[1], { isType: true });
    } else if (language === "zig") {
      const fnM = line.match(/^\s*(?:pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) add(fnM[1]);
      const tyM = line.match(/^\s*(?:pub\s+)?const\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:struct|enum|union)\b/);
      if (tyM) add(tyM[1], { isType: true });
    }
  }

  return [...names].sort();
}

const DOUBLE_TARGET_PATTERNS = {
  typescript: [/\b(?:vi|jest)\.mock\s*\(\s*["'`]([^"'`]+)["'`]/g],
  javascript: [/\b(?:vi|jest)\.mock\s*\(\s*["'`]([^"'`]+)["'`]/g],
  python: [/@(?:mock\.)?patch(?:\.object)?\s*\(\s*["']([^"']+)["']/g, /\bmonkeypatch\.setattr\s*\(\s*["']([^"']+)["']/g],
  java: [/\bmock\s*\(\s*([A-Z][A-Za-z0-9_]*)\.class\s*\)/g, /@(?:Mock|MockBean)\s+(?:private\s+)?([A-Z][A-Za-z0-9_]*)\b/g],
  kotlin: [/\bmockk<\s*([A-Z][A-Za-z0-9_]*)\s*>/g, /\bmock\s*\(\s*([A-Z][A-Za-z0-9_]*)::class/g],
  csharp: [/\bnew\s+Mock<\s*([A-Z][A-Za-z0-9_]*)\s*>/g, /\bSubstitute\.For<\s*([A-Z][A-Za-z0-9_]*)\s*>/g],
  php: [/\bcreate(?:Mock|Stub)\s*\(\s*([A-Za-z0-9_\\]+)::class/g, /\bMockery::mock\s*\(\s*([A-Za-z0-9_\\]+)::class/g],
  ruby: [/\b(?:instance_double|class_double|double)\s*\(\s*["']?([A-Za-z0-9_:]+)["']?/g],
  go: [/\bNewMock([A-Z][A-Za-z0-9_]*)\s*\(/g],
  rust: [/\bMock([A-Z][A-Za-z0-9_]*)::(?:new|default)\s*\(/g],
  cpp: [/\bMOCK_METHOD\s*\([^,]+,\s*([A-Za-z_][A-Za-z0-9_]*)/g],
  c: [],
  swift: [],
  zig: [],
};

export function extractTestDoubleTargets(text, language) {
  if (!text || !language) return [];
  const patterns = DOUBLE_TARGET_PATTERNS[language] || [];
  if (patterns.length === 0) return [];
  const clean = stripCommentsPreserveLines(text, language, { blankStrings: false });
  const targets = new Set();
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean)) !== null) {
      if (m[1]) targets.add(m[1]);
    }
  }
  return [...targets].sort();
}

export const REPEATED_DOUBLE_MIN_FILES = 3;
export const HEAVY_DOUBLE_FILE_MIN = 4;

export function aggregateRedeclaredHelpers(scaffoldingEntries, testFileSymbolsByFile) {
  const scaffoldFilesBySym = new Map();
  for (const entry of scaffoldingEntries) {
    for (const sym of entry.symbols || []) {
      const list = scaffoldFilesBySym.get(sym) || [];
      list.push(entry.file);
      scaffoldFilesBySym.set(sym, list);
    }
  }

  const testFilesBySym = new Map();
  for (const [file, symbols] of testFileSymbolsByFile.entries()) {
    for (const sym of symbols) {
      const list = testFilesBySym.get(sym) || [];
      list.push(file);
      testFilesBySym.set(sym, list);
    }
  }

  const redeclared = [];
  for (const [symbol, tFiles] of testFilesBySym.entries()) {
    const sFiles = scaffoldFilesBySym.get(symbol) || [];
    // Skip ultra-generic "setup" for test-to-test only collisions, but DO flag if it redeclares shared scaffolding
    if (sFiles.length === 0 && symbol === "setup") continue;
    const allFiles = [...new Set([...sFiles, ...tFiles])].sort();
    if (sFiles.length > 0 || allFiles.length >= 2) {
      redeclared.push({
        symbol,
        in_scaffolding: sFiles.length > 0,
        count: allFiles.length,
        files: allFiles,
      });
    }
  }

  return redeclared.sort(
    (a, b) => Number(b.in_scaffolding) - Number(a.in_scaffolding) || b.count - a.count || a.symbol.localeCompare(b.symbol),
  );
}

export function aggregateDoubleSignals(targetsByFile) {
  const filesByTarget = new Map();
  const heavyMockFiles = [];

  for (const [file, targets] of targetsByFile.entries()) {
    if (targets.length >= HEAVY_DOUBLE_FILE_MIN) {
      heavyMockFiles.push({ file, mock_targets: targets.length, targets });
    }
    for (const target of targets) {
      const list = filesByTarget.get(target) || [];
      list.push(file);
      filesByTarget.set(target, list);
    }
  }

  const repeatedDoubles = [];
  for (const [target, files] of filesByTarget.entries()) {
    const uniq = [...new Set(files)].sort();
    if (uniq.length >= REPEATED_DOUBLE_MIN_FILES) {
      repeatedDoubles.push({ target, count: uniq.length, files: uniq });
    }
  }

  return {
    repeated_doubles: repeatedDoubles.sort((a, b) => b.count - a.count || a.target.localeCompare(b.target)),
    heavy_mock_files: heavyMockFiles.sort((a, b) => b.mock_targets - a.mock_targets || a.file.localeCompare(b.file)),
  };
}
