/**
 * Static test-sprawl, mega-test, inline-mock-server, and repeated-module-mock detection.
 */

export const OVERSIZED_TEST_FILE_LOC = 500;
export const MEGA_TEST_LINES = 120;
export const INLINE_TEST_BLOAT_LOC = 150;
export const REPEATED_MOCK_MIN_FILES = 3;
export const DUPLICATED_HARNESS_MIN_FILES = 2;
export const TABLE_DRIVEN_MIN_SIMILAR = 4;
export const SMALL_TEST_MAX_LINES = 25;

const INLINE_SERVER_PATTERNS = [
  /\bTcpListener::bind\s*\(/g,
  /\baxum::serve\s*\(/g,
  /\bhttptest\.New(?:Unstarted)?Server\s*\(/g,
  /\bhttps?\.createServer\s*\(/g,
  /\bHTTPServer\s*\(/g,
  /\bnew\s+ServerSocket\s*\(/g,
  /\bMockServer::start\s*\(/g,
  /\bWireMockServer\b/g,
];

const MODULE_MOCK_PATTERNS = [
  /\b(?:vi|jest)\.mock\s*\(\s*["'`]([^"'`]+)["'`]/g,
  /@(?:mock\.)?patch\s*\(\s*["']([^"']+)["']/g,
];

const MID_TEST_UNMOUNT_PATTERN = /\bunmount\s*\(\s*\)/g;

const HARNESS_TYPE_RE =
  /\b(?:struct|class|interface)\s+((?:Mock|Fake|Stub|Test)[A-Za-z0-9_]*|[A-Za-z0-9_]*(?:Harness|Fixture|MockServer|FakeServer|MockClient|FakeClient|TestServer|TestClient))\b/g;

const HARNESS_FN_RE =
  /(?:^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+|^\s*(?:export\s+)?(?:async\s+)?function\s+|^\s*(?:export\s+)?const\s+|^\s*func\s+|^\s*(?:async\s+)?def\s+)(setup|teardown|(?:make|create|build|start|spawn|init|render|mock|fake|stub|new_test|exchange|register)_[a-z0-9_]+|(?:make|create|build|start|spawn|render|mock|fake|stub)[A-Z][A-Za-z0-9_]*)\b/gm;

export function extractHarnessSymbols(text) {
  const names = new Set();
  HARNESS_TYPE_RE.lastIndex = 0;
  let m;
  while ((m = HARNESS_TYPE_RE.exec(text)) !== null) {
    if (m[1]) names.add(m[1]);
  }
  HARNESS_FN_RE.lastIndex = 0;
  while ((m = HARNESS_FN_RE.exec(text)) !== null) {
    const name = m[1];
    if (name && name !== "teardown") {
      names.add(name);
    }
  }
  return [...names].sort();
}

function testNamePrefix(rawName) {
  const cleaned = String(rawName || "")
    .trim()
    .replace(/^test[_ ]+/i, "")
    .toLowerCase();
  if (!cleaned) return null;
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length < 2) return null;
  return tokens[0];
}

function collectTestSpans(text, language) {
  const lines = text.split(/\r?\n/);
  const spans = [];

  if (language === "rust") {
    for (let i = 0; i < lines.length; i += 1) {
      if (!/^\s*#\[\s*(?:[\w:]+::)?(?:test|rstest)(?:\s*\([^)]*\))?\s*\]/.test(lines[i])) continue;
      let fnIdx = i;
      while (fnIdx < lines.length && fnIdx <= i + 8 && !/\bfn\s+([A-Za-z0-9_]+)/.test(lines[fnIdx])) {
        fnIdx += 1;
      }
      const m = (lines[fnIdx] || "").match(/\bfn\s+([A-Za-z0-9_]+)/);
      if (!m) continue;
      const end = findBraceBlockEnd(lines, fnIdx);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "typescript" || language === "javascript") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(
        /^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo))?\s*\(\s*["'`]([^"'`]+)["'`]/,
      );
      if (!m) continue;
      const end = findParenBlockEnd(lines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "go") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*func\s+(Test\w*)\s*\(/);
      if (!m) continue;
      const end = findBraceBlockEnd(lines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "python") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*(?:async\s+)?def\s+(test_\w+)\s*\(/);
      if (!m) continue;
      const end = findPythonDefEnd(lines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  return spans;
}

function findTableDrivenCandidates(spans) {
  const byPrefix = new Map();
  for (const sp of spans) {
    if (sp.lines > SMALL_TEST_MAX_LINES) continue;
    const prefix = testNamePrefix(sp.name);
    if (!prefix || prefix.length < 3) continue;
    const list = byPrefix.get(prefix) || [];
    list.push(sp.name);
    byPrefix.set(prefix, list);
  }
  const candidates = [];
  for (const [prefix, names] of byPrefix.entries()) {
    if (names.length >= TABLE_DRIVEN_MIN_SIMILAR) {
      candidates.push({ prefix, count: names.length });
    }
  }
  return candidates.sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix));
}

function countPatternMatches(text, patterns) {
  let total = 0;
  for (const re of patterns) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += m.length;
  }
  return total;
}

function extractModuleMockTargets(text) {
  const targets = new Set();
  for (const re of MODULE_MOCK_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[1]) targets.add(m[1]);
    }
  }
  return [...targets].sort();
}

function findBraceBlockEnd(lines, startIdx) {
  let depth = 0;
  let started = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    for (let c = 0; c < line.length; c += 1) {
      const ch = line[c];
      if (ch === "{") {
        depth += 1;
        started = true;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
    if (started && depth <= 0) return i;
  }
  return lines.length - 1;
}

function findPythonDefEnd(lines, startIdx) {
  const baseIndent = (lines[startIdx].match(/^(\s*)/) || ["", ""])[1].length;
  let end = startIdx;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const indent = (line.match(/^(\s*)/) || ["", ""])[1].length;
    if (indent <= baseIndent) break;
    end = i;
  }
  return end;
}

function findParenBlockEnd(lines, startIdx) {
  let depth = 0;
  let started = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    for (let c = 0; c < line.length; c += 1) {
      const ch = line[c];
      if (ch === "(") {
        depth += 1;
        started = true;
      } else if (ch === ")") {
        depth -= 1;
      }
    }
    if (started && depth <= 0) return i;
  }
  return lines.length - 1;
}

export function findMegaTests(text, language, threshold = MEGA_TEST_LINES) {
  return collectTestSpans(text, language).filter((sp) => sp.lines >= threshold);
}

export function analyzeTestSprawl({ relPath, language, kind, testText, testLoc }) {
  if (!testText || (kind !== "test_file" && kind !== "inline_tests")) {
    return { signal: null, moduleMockTargets: [], harnessSymbols: [] };
  }

  const spans = collectTestSpans(testText, language);
  const megaTests = spans.filter((sp) => sp.lines >= MEGA_TEST_LINES);
  const tableCandidates = findTableDrivenCandidates(spans);
  const inlineMockServers = countPatternMatches(testText, INLINE_SERVER_PATTERNS);
  const moduleMockTargets = extractModuleMockTargets(testText);
  const harnessSymbols = extractHarnessSymbols(testText);
  const midTestUnmounts = countPatternMatches(testText, [MID_TEST_UNMOUNT_PATTERN]);

  const oversizedFile = kind === "test_file" && testLoc >= OVERSIZED_TEST_FILE_LOC;
  const inlineBloat =
    kind === "inline_tests" && (testLoc >= INLINE_TEST_BLOAT_LOC || inlineMockServers > 0);
  const heavyMocking = moduleMockTargets.length >= 4;

  const hasSignal =
    oversizedFile ||
    inlineBloat ||
    megaTests.length > 0 ||
    tableCandidates.length > 0 ||
    inlineMockServers > 0 ||
    heavyMocking ||
    midTestUnmounts > 0;

  if (!hasSignal) {
    return { signal: null, moduleMockTargets, harnessSymbols };
  }

  const signal = {
    file: relPath,
    kind,
    test_loc: testLoc,
  };
  if (oversizedFile) signal.oversized_test_file = true;
  if (inlineBloat) signal.inline_test_bloat = true;
  if (megaTests.length > 0) signal.mega_tests = megaTests;
  if (tableCandidates.length > 0) signal.table_driven_candidates = tableCandidates;
  if (inlineMockServers > 0) signal.inline_mock_servers = inlineMockServers;
  if (moduleMockTargets.length > 0) signal.module_mocks = moduleMockTargets.length;
  if (midTestUnmounts > 0) signal.mid_test_unmounts = midTestUnmounts;

  return { signal, moduleMockTargets, harnessSymbols };
}

export function aggregateRepeatedMocks(mockFilesByTarget) {
  const repeated = [];
  for (const [target, files] of mockFilesByTarget.entries()) {
    if (files.length >= REPEATED_MOCK_MIN_FILES) {
      repeated.push({ target, count: files.length, files: [...files].sort() });
    }
  }
  return repeated.sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));
}

export function aggregateDuplicatedHarnesses(harnessFilesBySymbol) {
  const duplicated = [];
  for (const [symbol, files] of harnessFilesBySymbol.entries()) {
    const uniq = [...new Set(files)].sort();
    if (uniq.length >= DUPLICATED_HARNESS_MIN_FILES) {
      duplicated.push({ symbol, count: uniq.length, files: uniq });
    }
  }
  return duplicated.sort((a, b) => b.count - a.count || a.symbol.localeCompare(b.symbol));
}
