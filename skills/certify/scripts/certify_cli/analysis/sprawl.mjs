/**
 * Static test-sprawl, mega-test, inline-mock-server, and repeated-module-mock detection.
 */

export const OVERSIZED_TEST_FILE_LOC = 500;
export const MEGA_TEST_LINES = 120;
export const INLINE_TEST_BLOAT_LOC = 150;
export const REPEATED_MOCK_MIN_FILES = 3;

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
  const lines = text.split(/\r?\n/);
  const found = [];

  if (language === "rust") {
    for (let i = 0; i < lines.length; i += 1) {
      if (!/^\s*#\[\s*(?:[\w:]+::)?(?:test|rstest)(?:\s*\([^)]*\))?\s*\]/.test(lines[i])) continue;
      let fnIdx = i + 1;
      while (fnIdx < lines.length && fnIdx <= i + 8 && !/\bfn\s+([A-Za-z0-9_]+)/.test(lines[fnIdx])) {
        fnIdx += 1;
      }
      const m = (lines[fnIdx] || "").match(/\bfn\s+([A-Za-z0-9_]+)/);
      if (!m) continue;
      const end = findBraceBlockEnd(lines, fnIdx);
      const span = end - i + 1;
      if (span >= threshold) {
        found.push({ name: m[1], line: i + 1, lines: span });
      }
      i = end;
    }
    return found;
  }

  if (language === "typescript" || language === "javascript") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(
        /^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo))?\s*\(\s*["'`]([^"'`]+)["'`]/,
      );
      if (!m) continue;
      const end = findParenBlockEnd(lines, i);
      const span = end - i + 1;
      if (span >= threshold) {
        found.push({ name: m[1], line: i + 1, lines: span });
      }
      i = end;
    }
    return found;
  }

  if (language === "go") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*func\s+(Test\w*)\s*\(/);
      if (!m) continue;
      const end = findBraceBlockEnd(lines, i);
      const span = end - i + 1;
      if (span >= threshold) {
        found.push({ name: m[1], line: i + 1, lines: span });
      }
      i = end;
    }
    return found;
  }

  if (language === "python") {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*(?:async\s+)?def\s+(test_\w+)\s*\(/);
      if (!m) continue;
      const end = findPythonDefEnd(lines, i);
      const span = end - i + 1;
      if (span >= threshold) {
        found.push({ name: m[1], line: i + 1, lines: span });
      }
      i = end;
    }
    return found;
  }

  return found;
}

export function analyzeTestSprawl({ relPath, language, kind, testText, testLoc }) {
  if (!testText || (kind !== "test_file" && kind !== "inline_tests")) {
    return { signal: null, moduleMockTargets: [] };
  }

  const megaTests = findMegaTests(testText, language);
  const inlineMockServers = countPatternMatches(testText, INLINE_SERVER_PATTERNS);
  const moduleMockTargets = extractModuleMockTargets(testText);
  const midTestUnmounts = countPatternMatches(testText, [MID_TEST_UNMOUNT_PATTERN]);

  const oversizedFile = kind === "test_file" && testLoc >= OVERSIZED_TEST_FILE_LOC;
  const inlineBloat =
    kind === "inline_tests" && (testLoc >= INLINE_TEST_BLOAT_LOC || inlineMockServers > 0);
  const heavyMocking = moduleMockTargets.length >= 4;

  const hasSignal =
    oversizedFile ||
    inlineBloat ||
    megaTests.length > 0 ||
    inlineMockServers > 0 ||
    heavyMocking ||
    midTestUnmounts > 0;

  if (!hasSignal) {
    return { signal: null, moduleMockTargets };
  }

  const signal = {
    file: relPath,
    kind,
    test_loc: testLoc,
  };
  if (oversizedFile) signal.oversized_test_file = true;
  if (inlineBloat) signal.inline_test_bloat = true;
  if (megaTests.length > 0) signal.mega_tests = megaTests;
  if (inlineMockServers > 0) signal.inline_mock_servers = inlineMockServers;
  if (moduleMockTargets.length > 0) signal.module_mocks = moduleMockTargets.length;
  if (midTestUnmounts > 0) signal.mid_test_unmounts = midTestUnmounts;

  return { signal, moduleMockTargets };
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
