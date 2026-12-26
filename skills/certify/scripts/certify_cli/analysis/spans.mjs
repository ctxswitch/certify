/**
 * Comment- and string-safe 13-language test-case span extractor.
 */

import {
  findBalancedEnd,
  findFunctionBodyEnd,
  findPythonBlockEnd,
  findRubyEnd,
  stripCommentsPreserveLines,
} from "./lexer.mjs";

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
      const end = findFunctionBodyEnd(codeLines, fnIdx);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "typescript" || language === "javascript") {
    for (let i = 0; i < rawLines.length; i += 1) {
      // Case A: Parameterized it.each(...)("name", ...) / test.for(...)("name", ...) / it.each`...`("name", ...)
      const eachM = codeLines[i].match(
        /^\s*(?:test|it)(?:\.(?:only|skip|concurrent|sequential))*\.(?:each|for)\s*([(`])/,
      );
      if (eachM) {
        let callStart = i;
        if (eachM[1] === "(") {
          const tableEnd = findBalancedEnd(codeLines, i, "(", ")");
          // Second invocation `(` starts on tableEnd (e.g. `])(`) or next non-empty line
          const afterTable = rawLines[tableEnd] || "";
          const hasSameLineCall = /\)\s*\(/.test(afterTable);
          if (hasSameLineCall) {
            callStart = tableEnd;
          } else {
            let nextIdx = tableEnd + 1;
            while (nextIdx < codeLines.length && !codeLines[nextIdx].trim()) nextIdx += 1;
            if (nextIdx < codeLines.length && /^\s*\(/.test(codeLines[nextIdx])) callStart = nextIdx;
            else {
              i = tableEnd;
              continue;
            }
          }
        } else {
          // Tagged template literal: find closing backtick in rawLines
          let btEnd = i;
          const firstBt = rawLines[i].indexOf("`");
          let closed = rawLines[i].indexOf("`", firstBt + 1) >= 0;
          while (!closed && btEnd + 1 < rawLines.length) {
            btEnd += 1;
            if (rawLines[btEnd].includes("`")) closed = true;
          }
          callStart = btEnd;
        }
        // Extract test name string from callStart..callStart+4
        let name = null;
        for (let k = callStart; k <= Math.min(callStart + 4, rawLines.length - 1); k += 1) {
          const slice = k === callStart && eachM[1] === "(" && /\)\s*\(/.test(rawLines[k])
            ? rawLines[k].slice(rawLines[k].indexOf(")(") + 1)
            : rawLines[k];
          const nm = slice.match(/["'`]([^"'`]+)["'`]/);
          if (nm) {
            name = nm[1];
            break;
          }
        }
        if (!name) continue;
        // Find end of the outer second `(...)` call starting at callStart
        let end;
        if (callStart === i && eachM[1] === "(") {
          // Single-line `it.each([...])("name", () => { ... })` — scan from second `(` after table `)`
          const lineText = codeLines[i];
          const splitIdx = lineText.indexOf(")(");
          if (splitIdx >= 0) {
            const fakeLines = [...codeLines];
            fakeLines[i] = `${" ".repeat(splitIdx + 1)}${lineText.slice(splitIdx + 1)}`;
            end = findBalancedEnd(fakeLines, i, "(", ")");
          } else {
            end = findBalancedEnd(codeLines, i, "(", ")");
          }
        } else if (eachM[1] === "(" && /\)\s*\(/.test(codeLines[callStart])) {
          const splitIdx = codeLines[callStart].indexOf(")(");
          const fakeLines = [...codeLines];
          fakeLines[callStart] = `${" ".repeat(splitIdx + 1)}${codeLines[callStart].slice(splitIdx + 1)}`;
          end = findBalancedEnd(fakeLines, callStart, "(", ")");
        } else {
          end = findBalancedEnd(codeLines, callStart, "(", ")");
        }
        spans.push({ name, line: i + 1, lines: end - i + 1 });
        i = end;
        continue;
      }

      // Case B: Standard it("name", ...) / test("name", ...) (single-line or multi-line name)
      if (!/^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo|sequential))?\s*\(/.test(codeLines[i])) continue;
      let m = rawLines[i].match(
        /^\s*(?:test|it)(?:\.(?:only|skip|concurrent|todo|sequential))?\s*\(\s*["'`]([^"'`]+)["'`]/,
      );
      if (!m && i + 1 < rawLines.length) {
        const nextM = rawLines[i + 1].match(/^\s*["'`]([^"'`]+)["'`]/);
        if (nextM) m = nextM;
      }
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
      const end = findFunctionBodyEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "python") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:async\s+)?def\s+(test_\w+)\s*\(/);
      if (!m) continue;
      const end = findPythonBlockEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "java" || language === "kotlin") {
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!/@(?:Test|ParameterizedTest|RepeatedTest)\b/.test(codeLines[i])) continue;
      let fnIdx = i;
      const fnRe =
        language === "kotlin"
          ? /\bfun\s+(`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)\s*\(/
          : /\b([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:throws\b[^{]*)?\{/;
      while (fnIdx < codeLines.length && fnIdx <= i + 6 && !fnRe.test(codeLines[fnIdx])) {
        fnIdx += 1;
      }
      const m = (codeLines[fnIdx] || "").match(fnRe);
      if (!m) continue;
      const end = findFunctionBodyEnd(codeLines, fnIdx);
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
      while (
        fnIdx < codeLines.length &&
        fnIdx <= i + 6 &&
        (fnIdx === i || !/\b(?:public|private|internal|async|void|Task)\b/.test(codeLines[fnIdx]))
      ) {
        fnIdx += 1;
      }
      const m = (codeLines[fnIdx] || "").match(fnRe);
      if (!m) continue;
      const end = findFunctionBodyEnd(codeLines, fnIdx);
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
      const end = findFunctionBodyEnd(codeLines, i);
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
      const end = findRubyEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "php") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:public\s+)?function\s+(test\w*)\s*\(/);
      if (!m) continue;
      const end = findFunctionBodyEnd(codeLines, i);
      spans.push({ name: m[1], line: i + 1, lines: end - i + 1 });
      i = end;
    }
    return spans;
  }

  if (language === "swift") {
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^\s*(?:override\s+)?func\s+(test\w*)\s*\(/);
      if (!m) continue;
      const end = findFunctionBodyEnd(codeLines, i);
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

const TEST_CASE_DECL_PATTERNS = {
  rust: [
    /#\[\s*(?:[\w:]+::)?test(?:\s*\([^)]*\))?\s*\]/g,
    /#\[\s*rstest(?:\s*\([^)]*\))?\s*\]/g,
    /#\[\s*test_case\s*\(/g,
  ],
  typescript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|sequential|each(?:\([^)]*\)|`)|for(?:\([^)]*\))))?\s*\(/g,
  ],
  javascript: [
    /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|concurrent|todo|sequential|each(?:\([^)]*\)|`)|for(?:\([^)]*\))))?\s*\(/g,
  ],
  go: [/^\s*func\s+Test\w*\s*\(\s*\w+\s+\*testing\.T\s*\)/gm, /\bt\.Run\s*\(/g],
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

export function countTestCaseDeclarations(text, language) {
  if (!text || !language) return 0;
  let total = 0;
  for (const re of TEST_CASE_DECL_PATTERNS[language] || []) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += m.length;
  }
  return total;
}
