/**
 * 13-language structural extractor for the Certify Test Graph:
 * extracts imports, production symbols, test-case bodies (calls + assertions),
 * local & shared helper spans (with call edges), and mocked trait/interface implementations.
 */

import { stripCommentsPreserveLines } from "./reliability.mjs";
import { collectTestSpans } from "./spans.mjs";

const CONTROL_AND_COMMON_CALLS = new Set([
  "if", "for", "while", "switch", "match", "catch", "else", "do", "return", "sizeof",
  "typeof", "using", "foreach", "lock", "when", "guard", "try", "finally", "throw",
  "new", "delete", "case", "default", "elif", "unless", "await", "async", "yield",
  "assert", "assert_eq", "assert_ne", "assert_matches", "debug_assert", "expect",
  "unwrap", "unwrap_err", "unwrap_or", "unwrap_or_default", "unwrap_or_else",
  "clone", "to_owned", "to_string", "into", "from", "as_ref", "as_str", "as_deref",
  "len", "is_empty", "is_some", "is_none", "is_ok", "is_err", "contains", "iter",
  "into_iter", "map", "filter", "collect", "push", "pop", "insert", "remove", "get",
  "set", "ok", "err", "some", "none", "vec", "format", "println", "eprintln", "print",
  "panic", "todo", "unreachable", "json", "lock", "spawn", "sleep", "timeout",
  "from_millis", "from_secs", "now", "default", "then", "catch", "resolve", "reject",
  "describe", "test", "it", "beforeEach", "afterEach", "beforeAll", "afterAll",
  "vi", "jest", "fn", "mock", "spyOn", "clearAllMocks", "resetAllMocks",
  "str", "int", "len", "list", "dict", "range", "isinstance", "getattr", "setattr",
  "make", "append", "cap", "close", "copy", "Errorf", "Fatalf", "Equal", "NoError",
  "new", "build", "finish", "send", "recv", "accept", "bind", "connect", "shutdown",
  "local_addr", "write_all", "read_exact", "read_to_string", "flush", "split", "join",
  "bytes", "text", "status", "headers", "body", "start", "stop", "open", "read", "write",
  "Error", "String", "Command", "Requests", "display", "path", "Helper", "Parallel",
  "Cleanup", "TempDir", "Context", "Background", "TODO", "WithTimeout", "WithCancel",
  "Load", "Store", "Add", "Lock", "Unlock", "RLock", "RUnlock", "Fatal", "Fail",
  "FailNow", "Log", "Logf", "Run", "Skip", "Skipf",
]);

const STDLIB_SKIP_INTERFACES = new Set([
  // Rust std/serde/async marker traits
  "Default", "Debug", "Display", "Clone", "Copy", "Drop", "Send", "Sync", "Unpin",
  "From", "Into", "TryFrom", "TryInto", "AsRef", "AsMut", "Deref", "DerefMut",
  "PartialEq", "Eq", "PartialOrd", "Ord", "Hash", "Error", "Iterator", "IntoIterator",
  "Future", "Stream", "Fn", "FnMut", "FnOnce", "Serialize", "Deserialize", "ToString",
  "FromStr", "Index", "IndexMut", "Add", "Sub", "Mul", "Div",
  // OOP/test framework base types across JS/TS/Java/Kotlin/C#/Python/Ruby/Swift/C++
  "Object", "Error", "Exception", "RuntimeException", "BaseException", "StandardError",
  "RuntimeError", "Array", "Map", "Set", "Promise", "EventEmitter", "Component",
  "PureComponent", "Serializable", "Comparable", "Cloneable", "AutoCloseable",
  "IDisposable", "IEquatable", "IComparable", "Equatable", "Hashable", "Codable",
  "Encodable", "Decodable", "Sendable", "Identifiable", "CustomStringConvertible",
  "TestCase", "XCTestCase", "Test", "Protocol", "ABC", "Enum", "NamedTuple", "TypedDict",
  "object", "dict", "list", "str",
]);

const ASSERTION_PATTERNS = {
  rust: [/\b(?:debug_)?assert(?:_eq|_ne|_matches)?!\s*\(/g, /\b\.expect\s*\(/g],
  typescript: [/\bexpect\s*\(/g, /\bassert(?:\.[a-zA-Z]+)?\s*\(/g],
  javascript: [/\bexpect\s*\(/g, /\bassert(?:\.[a-zA-Z]+)?\s*\(/g],
  go: [/\b(?:t|b)\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(/g, /\b(?:assert|require)\.[A-Z]\w*\s*\(/g],
  python: [/\bassert\b/g, /\bself\.assert\w+\s*\(/g, /\bpytest\.raises\s*\(/g],
  java: [/\bassert(?:Equals|NotEquals|True|False|Null|NotNull|Throws|That|ArrayEquals|Same)\s*\(/g, /\bAssertions\.\w+\s*\(/g],
  kotlin: [/\bassert(?:Equals|NotEquals|True|False|Null|NotNull|Throws|That|FailsWith)\s*[<(]/g, /\bshould(?:Be|Equal|Throw|Contain)\b/g],
  csharp: [/\bAssert\.\w+\s*\(/g, /\.Should\s*\(/g],
  c: [/\b(?:assert|ck_assert\w*|ASSERT_\w+|EXPECT_\w+)\s*\(/g],
  cpp: [/\b(?:ASSERT_\w+|EXPECT_\w+|REQUIRE\w*|CHECK\w*|assert)\s*\(/g],
  ruby: [/\bexpect\s*\(/g, /\bassert(?:_\w+)?\s*[\s(]/g, /\brefute(?:_\w+)?\s*[\s(]/g],
  php: [/\$this->assert\w+\s*\(/g, /\bexpect\s*\(/g, /\bAssert::\w+\s*\(/g],
  swift: [/\bXCTAssert\w*\s*\(/g, /#expect\s*\(/g, /#require\s*\(/g],
  zig: [/\b(?:std\.)?testing\.expect\w*\s*\(/g, /\bstd\.debug\.assert\s*\(/g],
};

function findBalancedEnd(lines, startIdx, openCh = "{", closeCh = "}") {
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
    if (!started && line.includes(";")) return i;
  }
  return Math.min(startIdx + 1, lines.length - 1);
}

function findPythonBlockEnd(lines, startIdx) {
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

function findRubyEnd(lines, startIdx) {
  let depth = 0;
  let started = false;
  const openRe = /\b(?:do|def|if|unless|case|while|until|for|begin|class|module)\b/g;
  const endRe = /\bend\b/g;
  for (let i = startIdx; i < lines.length; i += 1) {
    const opens = (lines[i].match(openRe) || []).length;
    const closes = (lines[i].match(endRe) || []).length;
    if (opens > 0) started = true;
    depth += opens - closes;
    if (started && depth <= 0) return i;
  }
  return Math.min(startIdx + 1, lines.length - 1);
}

export function extractCallsFromCode(codeText) {
  const calls = new Set();
  // Match qualified (Type::fn, mod::fn, obj.method) and bare fn(...) calls
  const re = /(?:([A-Za-z_][A-Za-z0-9_]*)\s*(?:::|\.|->)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:::<[^>]*>)?\s*\(/g;
  let m;
  while ((m = re.exec(codeText)) !== null) {
    const qual = m[1] || "";
    const name = m[2];
    if (!name || name.length < 2) continue;
    if (CONTROL_AND_COMMON_CALLS.has(name)) continue;
    if (qual && !["self", "Self", "this", "super", "crate", "std", "tokio"].includes(qual)) {
      calls.add(`${qual}::${name}`);
    }
    calls.add(name);
  }
  // Match JSX component usage <ComponentName
  const jsxRe = /<([A-Z][A-Za-z0-9_]*)\b/g;
  while ((m = jsxRe.exec(codeText)) !== null) {
    calls.add(m[1]);
  }
  return [...calls].sort();
}

export function countAssertionsInCode(codeText, language) {
  const patterns = ASSERTION_PATTERNS[language] || [];
  let count = 0;
  for (const re of patterns) {
    re.lastIndex = 0;
    const m = codeText.match(re);
    if (m) count += m.length;
  }
  return count;
}

/**
 * Extract internal module/file imports across all 13 languages.
 */
export function extractModuleImports(text, language) {
  if (!text || !language) return [];
  const clean = stripCommentsPreserveLines(text, language, { blankStrings: false });
  const modules = new Set();

  const addMod = (raw) => {
    const v = String(raw || "").trim();
    if (v) modules.add(v);
  };

  if (language === "rust") {
    // `use crate::foo::bar` or `use <workspace_crate>::module::...`
    for (const m of clean.matchAll(/\buse\s+((?:crate|super|[a-z][a-z0-9_]*)(?:::[a-z][a-z0-9_]*)+)/g)) {
      const parts = m[1].split("::");
      if (parts[0] === "std" || parts[0] === "core" || parts[0] === "alloc") continue;
      addMod(parts.slice(0, 2).join("::"));
    }
    // Inline qualified paths like `agent::nodes::run_node_monitor(` (not preceded by `::` so nested paths like `k8s::apis::meta::v1` don't split mid-path)
    for (const m of clean.matchAll(/(?<![A-Za-z0-9_:]):?([a-z][a-z0-9_]*)::([a-z][a-z0-9_]*)::[A-Za-z_]/g)) {
      if (m[1] === "std" || m[1] === "core" || m[1] === "alloc") continue;
      addMod(`${m[1]}::${m[2]}`);
    }
  } else if (language === "typescript" || language === "javascript") {
    for (const m of clean.matchAll(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1] || m[2];
      if (spec && (spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("~/") || spec.startsWith("src/"))) {
        addMod(spec);
      }
    }
  } else if (language === "go") {
    for (const m of clean.matchAll(/(?:^|\s)["']([a-z0-9.-]+\/[^"']+)["']/gm)) {
      addMod(m[1]);
    }
  } else if (language === "python") {
    for (const m of clean.matchAll(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\b|^\s*import\s+([A-Za-z0-9_.]+)/gm)) {
      addMod(m[1] || m[2]);
    }
  } else if (language === "java" || language === "kotlin") {
    for (const m of clean.matchAll(/^\s*import\s+(?:static\s+)?([A-Za-z0-9_.]+)/gm)) {
      const segs = m[1].split(".");
      if (segs.length >= 2 && !["java", "javax", "kotlin", "kotlinx", "org.junit", "org.mockito"].includes(segs[0])) {
        addMod(segs.slice(0, Math.min(segs.length - 1, 4)).join("."));
      }
    }
  } else if (language === "csharp") {
    for (const m of clean.matchAll(/^\s*using\s+([A-Za-z0-9_.]+)\s*;/gm)) {
      if (!m[1].startsWith("System") && !m[1].startsWith("Xunit") && !m[1].startsWith("NUnit") && !m[1].startsWith("Moq")) {
        addMod(m[1]);
      }
    }
  } else if (language === "c" || language === "cpp") {
    for (const m of clean.matchAll(/^\s*#include\s*"([^"]+)"/gm)) {
      addMod(m[1]);
    }
  } else if (language === "ruby") {
    for (const m of clean.matchAll(/\brequire_relative\s+["']([^"']+)["']/g)) {
      addMod(m[1]);
    }
  } else if (language === "php") {
    for (const m of clean.matchAll(/^\s*use\s+([A-Za-z0-9_\\]+)/gm)) {
      if (!m[1].startsWith("PHPUnit\\")) addMod(m[1]);
    }
  } else if (language === "swift") {
    for (const m of clean.matchAll(/^\s*(?:@testable\s+)?import\s+([A-Za-z0-9_]+)/gm)) {
      if (!["Foundation", "XCTest", "Testing", "Swift"].includes(m[1])) addMod(m[1]);
    }
  } else if (language === "zig") {
    for (const m of clean.matchAll(/@import\s*\(\s*"([^"]+)"\s*\)/g)) {
      if (m[1] !== "std" && m[1] !== "builtin") addMod(m[1]);
    }
  }

  return [...modules].sort();
}

/**
 * Extract mocked trait / interface / base-class implementations in test & scaffolding files.
 */
export function extractInterfaceImpls(text, language) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const lines = code.split(/\r?\n/);
  const impls = [];
  const seen = new Set();

  const pushImpl = (ifaceRaw, typeName, startIdx, endIdx) => {
    const iface = String(ifaceRaw || "")
      .replace(/<[^>]*>/g, "")
      .replace(/\([^)]*\)/g, "")
      .split(/::|\\|\./)
      .pop()
      .trim();
    const ty = String(typeName || "").trim();
    if (!iface || !ty || iface.length < 2 || STDLIB_SKIP_INTERFACES.has(iface)) return;
    const key = `${iface}::${ty}`;
    if (seen.has(key)) return;
    seen.add(key);
    impls.push({
      interface: iface,
      type: ty,
      line: startIdx + 1,
      end_line: endIdx + 1,
      loc: endIdx - startIdx + 1,
    });
  };

  if (language === "go") {
    const rawLines = text.split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i += 1) {
      const m = rawLines[i].match(
        /^\s*\/\/\s*([A-Za-z_][A-Za-z0-9_]*)\s+is an autogenerated mock type for the\s+([A-Za-z_][A-Za-z0-9_]*)\s+type\b/,
      );
      if (m) {
        const typeIdx = Math.min(i + 1, lines.length - 1);
        const end = findBalancedEnd(lines, typeIdx);
        pushImpl(m[2], m[1], typeIdx, end);
      }
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (language === "rust") {
      const m = line.match(
        /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+([A-Za-z0-9_:]+(?:<[^>]*>)?)\s+for\s+([A-Z][A-Za-z0-9_]*)\b/,
      );
      if (m) {
        const end = findBalancedEnd(lines, i);
        pushImpl(m[1], m[2], i, end);
      }
    } else if (language === "go") {
      const varM = line.match(
        /^\s*var\s+_\s+(?:[A-Za-z0-9_]+\.)?([A-Z][A-Za-z0-9_]*)\s*=\s*(?:\(\*([A-Za-z_][A-Za-z0-9_]*)\)\s*\(\s*nil\s*\)|&?([A-Za-z_][A-Za-z0-9_]*)\s*\{)/,
      );
      if (varM) {
        pushImpl(varM[1], varM[2] || varM[3], i, i);
        continue;
      }
      const stM = line.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\s*\{/);
      if (stM) {
        const end = findBalancedEnd(lines, i);
        for (let k = i + 1; k <= end; k += 1) {
          const embM = lines[k].match(/^\s*(?:[A-Za-z0-9_]+\.)?Unimplemented([A-Z][A-Za-z0-9_]*)\s*$/);
          if (embM) pushImpl(embM[1], stM[1], i, end);
        }
      }
    } else if (language === "typescript" || language === "javascript") {
      const m = line.match(
        /\bclass\s+([A-Z][A-Za-z0-9_$]*)(?:<[^>]*>)?\s+(?:extends\s+([A-Z][A-Za-z0-9_$.<>]*))?\s*(?:implements\s+([A-Za-z0-9_$,.<>\s]+?))?\s*\{/,
      );
      if (m && (m[2] || m[3])) {
        const end = findBalancedEnd(lines, i);
        if (m[2]) pushImpl(m[2], m[1], i, end);
        if (m[3]) {
          for (const part of m[3].split(",")) pushImpl(part, m[1], i, end);
        }
      }
    } else if (language === "java" || language === "php") {
      const m = line.match(
        /\bclass\s+([A-Z][A-Za-z0-9_]*)(?:<[^>]*>)?\s+(?:extends\s+([A-Za-z0-9_.\\<>]+))?\s*(?:implements\s+([A-Za-z0-9_.\\,<>\s]+?))?\s*\{/,
      );
      if (m && (m[2] || m[3])) {
        const end = findBalancedEnd(lines, i);
        if (m[2]) pushImpl(m[2], m[1], i, end);
        if (m[3]) {
          for (const part of m[3].split(",")) pushImpl(part, m[1], i, end);
        }
      }
    } else if (language === "kotlin" || language === "csharp" || language === "swift") {
      const m = line.match(
        /\b(?:class|struct|actor|object)\s+([A-Z][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\([^)]*\))?\s*:\s*([A-Za-z0-9_.,<>()\s]+?)\s*(?:\{|where\b|$)/,
      );
      if (m && m[2]) {
        const end = findBalancedEnd(lines, i);
        for (const part of m[2].split(",")) pushImpl(part, m[1], i, end);
      }
    } else if (language === "python") {
      const m = line.match(/^\s*class\s+([A-Z][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*:/);
      if (m) {
        const end = findPythonBlockEnd(lines, i);
        for (const part of m[2].split(",")) pushImpl(part, m[1], i, end);
      }
    } else if (language === "ruby") {
      const m = line.match(/^\s*class\s+([A-Z][A-Za-z0-9_]*)\s*<\s*([A-Z][A-Za-z0-9_:]+)/);
      if (m) {
        const end = findRubyEnd(lines, i);
        pushImpl(m[2], m[1], i, end);
      }
    } else if (language === "cpp") {
      const m = line.match(
        /\b(?:class|struct)\s+([A-Z][A-Za-z0-9_]*)\s*:\s*(?:(?:public|protected|private)\s+)?([A-Za-z0-9_:<>,\s]+?)\s*\{/,
      );
      if (m) {
        const end = findBalancedEnd(lines, i);
        for (const part of m[2].split(",")) {
          pushImpl(part.replace(/\b(?:public|protected|private|virtual)\b/g, ""), m[1], i, end);
        }
      }
    }
  }

  return impls;
}

/**
 * Extract top-level functions & types with exact line spans (used for BOTH production symbols
 * and local/shared helper definitions inside test files).
 */
export function extractSpannedSymbols(text, language, { skipLineRanges = [] } = {}) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const lines = code.split(/\r?\n/);
  const symbols = [];

  const insideSkipped = (line1) =>
    skipLineRanges.some((r) => line1 >= r.start && line1 <= r.end);

  const pushSym = (name, kind, startIdx, endIdx, isPublic) => {
    if (!name || name.length < 2) return;
    if (insideSkipped(startIdx + 1)) return;
    const bodyText = lines.slice(startIdx, endIdx + 1).join("\n");
    symbols.push({
      name,
      kind,
      pub: Boolean(isPublic),
      line: startIdx + 1,
      end_line: endIdx + 1,
      loc: endIdx - startIdx + 1,
      assertions: kind === "fn" ? countAssertionsInCode(bodyText, language) : 0,
      calls: kind === "fn" ? extractCallsFromCode(bodyText) : [],
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    if (insideSkipped(i + 1)) continue;
    const line = lines[i];

    if (language === "rust") {
      const prev = `${lines[i - 1] || ""} ${lines[i - 2] || ""}`;
      if (/#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case)\b/.test(prev)) continue;
      const fnM = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/);
      if (fnM) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]));
        i = end;
        continue;
      }
      const tyM = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) {
        const end = findBalancedEnd(lines, i);
        pushSym(tyM[2], "type", i, end, Boolean(tyM[1]));
      }
    } else if (language === "typescript" || language === "javascript") {
      const fnM = line.match(/^\s*(export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/);
      if (fnM) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]));
        i = end;
        continue;
      }
      const arrowM = line.match(
        /^\s*(export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>/,
      );
      if (arrowM) {
        const end = findBalancedEnd(lines, i);
        pushSym(arrowM[2], "fn", i, end, Boolean(arrowM[1]));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*(export\s+(?:default\s+)?)?(?:class|interface)\s+([A-Z][A-Za-z0-9_$]*)\b/);
      if (clsM) {
        const end = findBalancedEnd(lines, i);
        pushSym(clsM[2], "type", i, end, Boolean(clsM[1]));
      }
    } else if (language === "go") {
      const fnM = line.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM && !fnM[1].startsWith("Test")) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, /^[A-Z]/.test(fnM[1]));
        i = end;
        continue;
      }
      const tyM = line.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/);
      if (tyM) {
        const end = findBalancedEnd(lines, i);
        pushSym(tyM[1], "type", i, end, /^[A-Z]/.test(tyM[1]));
      }
    } else if (language === "python") {
      const fnM = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM && !fnM[2].startsWith("test_")) {
        const end = findPythonBlockEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, !fnM[2].startsWith("_"));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (clsM) {
        const end = findPythonBlockEnd(lines, i);
        pushSym(clsM[1], "type", i, end, !clsM[1].startsWith("_"));
      }
    } else if (language === "java" || language === "csharp" || language === "kotlin" || language === "swift" || language === "php") {
      const fnRe =
        language === "kotlin"
          ? /^\s*(?:(?:public|private|internal|override|suspend|inline)\s+)*fun\s+(?:<[^>]+>\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/
          : language === "swift"
            ? /^\s*(?:(?:public|private|internal|fileprivate|static|override)\s+)*func\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/
            : language === "php"
              ? /^\s*(?:(?:public|private|protected|static|final)\s+)*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
              : /^\s*(?:(?:public|private|protected|internal|static|virtual|override|async|final|abstract)\s+)+[A-Za-z0-9_<>\[\]?,.\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/;
      const fnM = line.match(fnRe);
      if (fnM && !/^test/i.test(fnM[1])) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, /\bpublic\b/.test(line) || language === "kotlin");
        i = end;
        continue;
      }
      const tyM = line.match(/\b(?:class|interface|struct|record|enum|actor|object|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) {
        const end = findBalancedEnd(lines, i);
        pushSym(tyM[1], "type", i, end, /\bpublic\b/.test(line) || language === "kotlin");
      }
    } else if (language === "ruby") {
      const fnM = line.match(/^\s*def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_!?]*)\b/);
      if (fnM && !fnM[1].startsWith("test_")) {
        const end = findRubyEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, !fnM[1].startsWith("_"));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*(?:class|module)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (clsM) {
        const end = findRubyEnd(lines, i);
        pushSym(clsM[1], "type", i, end, true);
      }
    } else if (language === "c" || language === "cpp") {
      const fnM = line.match(/^(?:static\s+|inline\s+|virtual\s+)?[A-Za-z_][A-Za-z0-9_:*&<>\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const\s*)?\{/);
      if (fnM && !fnM[1].startsWith("test_")) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, !line.trimStart().startsWith("static"));
        i = end;
      }
    } else if (language === "zig") {
      const fnM = line.match(/^\s*(pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) {
        const end = findBalancedEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]));
        i = end;
      }
    }
  }

  return symbols;
}

/**
 * Extract rich test-case details (span, assertion count, call tokens) for every test in testText.
 */
export function extractTestCasesWithCalls(testText, language) {
  if (!testText || !language) return [];
  const spans = collectTestSpans(testText, language);
  if (spans.length === 0) return [];
  const codeLines = stripCommentsPreserveLines(testText, language, { blankStrings: true }).split(/\r?\n/);

  return spans.map((sp) => {
    const body = codeLines.slice(sp.line - 1, sp.line - 1 + sp.lines).join("\n");
    return {
      name: sp.name,
      line: sp.line,
      end_line: sp.line + sp.lines - 1,
      loc: sp.lines,
      assertions: countAssertionsInCode(body, language),
      calls: extractCallsFromCode(body),
    };
  });
}
