/**
 * Comment- and string-safe 13-language test-case span extractor.
 * Emits directional structure signals (long tests for failure-localization review and
 * clusters of small similar tests for table-driven review) — never automatic verdicts.
 */

import { stripCommentsPreserveLines } from "./reliability.mjs";

export const LONG_TEST_LINES = 120;
export const SMALL_TEST_MAX_LINES = 25;
export const SIMILAR_SMALL_MIN = 4;

function findBalancedEnd(lines, startIdx, openCh, closeCh) {
  let depth = 0;
  let started = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    for (let c = 0; c < line.length; c += 1) {
      if (line[c] === openCh) {
        depth += 1;
        started = true;
      } else if (line[c] === closeCh) {
        depth -= 1;
        if (started && depth <= 0) return i;
      }
    }
  }
  return lines.length - 1;
}

function findPythonDefEnd(lines, startIdx) {
  const baseIndent = (lines[startIdx].match(/^(\s*)/) || ["", ""])[1].length;
  let end = startIdx;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    const indent = (lines[i].match(/^(\s*)/) || ["", ""])[1].length;
    if (indent <= baseIndent) break;
    end = i;
  }
  return end;
}

function findRubyBlockEnd(lines, startIdx) {
  let depth = 0;
  let started = false;
  const openRe = /\b(?:do|def|if|unless|case|while|until|for|begin|class|module)\b/g;
  const endRe = /\bend\b/g;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    const opens = (line.match(openRe) || []).length;
    const closes = (line.match(endRe) || []).length;
    if (opens > 0) started = true;
    depth += opens - closes;
    if (started && depth <= 0) return i;
  }
  return lines.length - 1;
}

export function collectTestSpans(text, language) {
  if (!text || !language) return [];
  const rawLines = text.split(/\r?\n/);
  const codeLines = stripCommentsPreserveLines(text, language, { blankStrings: true }).split(/\r?\n/);
  const spans = [];

  if (language === "rust") {
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!/^\s*#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case)(?:\s*\([^)]*\))?\s*\]/.test(codeLines[i])) continue;
      let fnIdx = i;
      while (fnIdx < codeLines.length && fnIdx <= i + 8 && !/\bfn\s+([A-Za-z0-9_]+)/.test(codeLines[fnIdx])) {
        fnIdx += 1;
      }
      const m = (codeLines[fnIdx] || "").match(/\bfn\s+([A-Za-z0-9_]+)/);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, fnIdx, "{", "}");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "typescript" || language === "javascript") {
    for (let i = 0; i < rawLines.length; i += 1) {
      if (!/^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo))?\s*\(/.test(codeLines[i])) continue;
      const m = rawLines[i].match(
        /^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo))?\s*\(\s*["'`]([^"'`]+)["'`]/,
      );
      if (!m) continue;
      const end = findBalancedEnd(codeLines, i, "(", ")");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "go") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*func\s+(Test\w*)\s*\(/);
      if (!m || m[1] === "TestMain") continue;
      const end = findBalancedEnd(codeLines, i, "{", "}");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "python") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:async\s+)?def\s+(test_\w+)\s*\(/);
      if (!m) continue;
      const end = findPythonDefEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "java" || language === "kotlin") {
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!/@(?:Test|ParameterizedTest|RepeatedTest)\b/.test(codeLines[i])) continue;
      let fnIdx = i;
      const fnRe = language === "kotlin" ? /\bfun\s+(`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)\s*\(/ : /\b([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:throws\b[^{]*)?\{/;
      while (fnIdx < codeLines.length && fnIdx <= i + 6 && !fnRe.test(codeLines[fnIdx])) {
        fnIdx += 1;
      }
      const m = (codeLines[fnIdx] || "").match(fnRe);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, fnIdx, "{", "}");
      spans.push({ name: m[1].replace(/`/g, ""), line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "csharp") {
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!/\[\s*(?:Fact|Theory|Test|TestMethod|TestCase)\b/.test(codeLines[i])) continue;
      let fnIdx = i;
      const fnRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/;
      while (fnIdx < codeLines.length && fnIdx <= i + 6 && (fnIdx === i || !/\b(?:public|private|internal|async|void|Task)\b/.test(codeLines[fnIdx]))) {
        fnIdx += 1;
      }
      const m = (codeLines[fnIdx] || "").match(fnRe);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, fnIdx, "{", "}");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "c" || language === "cpp") {
    for (let i = 0; i < rawLines.length; i += 1) {
      const m =
        rawLines[i].match(/^\s*(?:TEST|TEST_F|TEST_P|TYPED_TEST)\s*\(\s*([A-Za-z0-9_]+)\s*,\s*([A-Za-z0-9_]+)\s*\)/) ||
        rawLines[i].match(/^\s*(?:TEST_CASE|SCENARIO)\s*\(\s*"([^"]+)"/) ||
        codeLines[i].match(/^\s*(?:static\s+)?void\s+(test_\w+)\s*\(/);
      if (!m) continue;
      const name = m[2] ? `${m[1]}_${m[2]}` : m[1];
      const end = findBalancedEnd(codeLines, i, "{", "}");
      spans.push({ name, line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "ruby") {
    for (let i = 0; i < rawLines.length; i += 1) {
      const m =
        rawLines[i].match(/^\s*(?:it|specify|example|test)\s+["']([^"']+)["']/) ||
        codeLines[i].match(/^\s*def\s+(test_\w+)/);
      if (!m) continue;
      const end = findRubyBlockEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "php") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:public\s+)?function\s+(test\w*)\s*\(/);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, i, "{", "}");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "swift") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:override\s+)?func\s+(test\w*)\s*\(/);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, i, "{", "}");
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "zig") {
    for (let i = 0; i < rawLines.length; i += 1) {
      const m = rawLines[i].match(/^\s*test\s+(?:"([^"]*)"\s*)?\{/);
      if (!m) continue;
      const end = findBalancedEnd(codeLines, i, "{", "}");
      spans.push({ name: m[1] || `test_${i + 1}`, line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  return spans;
}

function leadingStem(rawName) {
  const cleaned = String(rawName || "")
    .trim()
    .replace(/^test[_ ]+/i, "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase();
  if (!cleaned) return null;
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length < 2) return null;
  return tokens[0].length >= 3 ? tokens[0] : null;
}

export function scanStructureSignals(relPath, testText, language, kind) {
  if (!testText || !language) return null;
  const spans = collectTestSpans(testText, language);
  if (spans.length === 0) return null;

  const longTests = spans.filter((sp) => sp.lines >= LONG_TEST_LINES);
  const byStem = new Map();
  for (const sp of spans) {
    if (sp.lines > SMALL_TEST_MAX_LINES) continue;
    const stem = leadingStem(sp.name);
    if (!stem) continue;
    const list = byStem.get(stem) || [];
    list.push(sp.name);
    byStem.set(stem, list);
  }
  const similarSmallTests = [];
  for (const [stem, names] of byStem.entries()) {
    if (names.length >= SIMILAR_SMALL_MIN) {
      similarSmallTests.push({ stem, count: names.length });
    }
  }
  similarSmallTests.sort((a, b) => b.count - a.count || a.stem.localeCompare(b.stem));

  if (longTests.length === 0 && similarSmallTests.length === 0) return null;

  const out = { file: relPath, language, kind };
  if (longTests.length > 0) out.long_tests = longTests;
  if (similarSmallTests.length > 0) out.similar_small_tests = similarSmallTests;
  return out;
}
