/**
 * Single-pass 13-language structural extractor for the 5-node Test Relationship Graph:
 * Prod symbols, Test cases (with state vs. interaction verifications and pure grammar loops),
 * Fixtures (with control-flow separation of data vs. logic), TestDoubles (interfaces & modules),
 * and module imports.
 */

import {
  findBalancedEnd,
  findFunctionBodyEnd,
  findPythonBlockEnd,
  findRubyEnd,
  stripCommentsPreserveLines,
} from "./lexer.mjs";
import { extractResourceTouches } from "./resources.mjs";
import { computeStructuralSketch } from "./similarity.mjs";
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
  "from_millis", "from_secs", "now", "default", "then", "resolve", "reject",
  "describe", "test", "it", "beforeEach", "afterEach", "beforeAll", "afterAll",
  "vi", "jest", "fn", "mock", "spyOn", "clearAllMocks", "resetAllMocks",
  "str", "int", "list", "dict", "range", "isinstance", "getattr", "setattr",
  "make", "append", "cap", "copy", "Errorf", "Fatalf", "Equal", "NoError",
  "local_addr", "write_all", "read_exact", "read_to_string", "flush", "split", "join",
  "bytes", "text", "status", "headers", "body",
  "Error", "String", "Command", "Requests", "display", "path", "Helper", "Parallel",
  "Cleanup", "TempDir", "Context", "Background", "TODO", "WithTimeout", "WithCancel",
  "Add", "Lock", "Unlock", "RLock", "RUnlock", "Fatal", "Fail",
  "FailNow", "Log", "Logf", "Skip", "Skipf",
  "Scan", "Value", "MarshalJSON", "UnmarshalJSON", "MarshalText", "UnmarshalText",
  "GoString", "Next", "Err", "Exec", "Query", "QueryRow", "Begin", "Commit", "Rollback",
]);

const STDLIB_SKIP_INTERFACES = new Set([
  "Default", "Debug", "Display", "Clone", "Copy", "Drop", "Send", "Sync", "Unpin",
  "From", "Into", "TryFrom", "TryInto", "AsRef", "AsMut", "Deref", "DerefMut",
  "PartialEq", "Eq", "PartialOrd", "Ord", "Hash", "Error", "Iterator", "IntoIterator",
  "Future", "Stream", "Fn", "FnMut", "FnOnce", "Serialize", "Deserialize", "ToString",
  "FromStr", "Index", "IndexMut", "Add", "Sub", "Mul", "Div",
  "Object", "Exception", "RuntimeException", "BaseException", "StandardError",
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

// Interaction verification checks (Meszaros/Google Behavior Verification via mocks/spies)
const INTERACTION_ASSERTION_PATTERNS = [
  /\.toHaveBeen(?:Called|LastCalled|NthCalled|CalledWith|CalledTimes|CalledExactlyOnceWith)\w*\s*\(/g,
  /\.assert_(?:called|called_once|called_with|called_once_with|any_call|has_calls|not_called)\s*\(/g,
  /\.(?:AssertExpectations|AssertCalled|AssertNotCalled|AssertNumberOfCalls)\s*\(/g,
  /\b(?:Mockito\.)?verify\s*\(/g,
  /\.Verify(?:All|NoOtherCalls)?\s*\(/g,
  /\bEXPECT_CALL\s*\(/g,
  /\b(?:to|not_to)\s+have_received\b/g,
  /->expects\s*\(/g,
];

const MODULE_DOUBLE_PATTERNS = {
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

export function countControlFlow(codeText) {
  if (!codeText) return 0;
  const m = codeText.match(/\b(?:if|elif|for|while|loop|switch|match|select|catch|except|rescue)\b/g);
  return m ? m.length : 0;
}

export function hasLoopOrParameterized(bodyText, rawHeaderText, ownLineText = "") {
  const header = rawHeaderText || "";
  const own = ownLineText || "";
  if (/\b(?:test|it)(?:\.(?:only|skip|concurrent|sequential))*\.(?:each|for)\b/.test(own)) {
    return true;
  }
  if (
    /@pytest\.mark\.parametrize\b|@ParameterizedTest\b|\[\s*(?:Theory|InlineData|TestCase)\b|#\[\s*(?:rstest|test_case)\b|@dataProvider\b/.test(
      header,
    )
  ) {
    return true;
  }
  return /\b(?:for|while)\b|\.(?:each|forEach)\s*\(/.test(bodyText || "");
}

export function countVerifications(codeText, language) {
  if (!codeText || !language) return { state: 0, interaction: 0, total: 0 };
  let total = 0;
  for (const re of ASSERTION_PATTERNS[language] || []) {
    re.lastIndex = 0;
    const m = codeText.match(re);
    if (m) total += m.length;
  }
  let interaction = 0;
  for (const re of INTERACTION_ASSERTION_PATTERNS) {
    re.lastIndex = 0;
    const m = codeText.match(re);
    if (m) interaction += m.length;
  }
  const effectiveTotal = Math.max(total, interaction);
  return {
    state: Math.max(0, effectiveTotal - interaction),
    interaction,
    total: effectiveTotal,
  };
}

export function extractCallsFromCode(codeText) {
  const calls = new Set();
  const SELF_QUALS = new Set(["self", "Self", "this", "super", "crate", "std", "tokio", "t", "b"]);
  const re = /(?:([A-Za-z_][A-Za-z0-9_]*)\s*(?:::|\.|->)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:(?:::)?<[^<>()]*>)?\s*\(/g;
  let m;
  while ((m = re.exec(codeText)) !== null) {
    const qual = m[1] || "";
    const name = m[2];
    if (!name || name.length < 2 || CONTROL_AND_COMMON_CALLS.has(name)) continue;
    if (qual && !SELF_QUALS.has(qual)) {
      calls.add(`${qual}::${name}`);
    } else if (!qual || qual === "self" || qual === "this" || qual === "super" || qual === "crate") {
      calls.add(name);
    }
  }
  const jsxRe = /<([A-Z][A-Za-z0-9_]*)\b/g;
  while ((m = jsxRe.exec(codeText)) !== null) calls.add(m[1]);
  return [...calls].sort();
}

export function extractIdentifierTokens(codeText) {
  const ids = new Set();
  const re = /\b([A-Za-z_$][A-Za-z0-9_$]{2,})\b/g;
  let m;
  while ((m = re.exec(codeText || "")) !== null) {
    if (!CONTROL_AND_COMMON_CALLS.has(m[1])) ids.add(m[1]);
  }
  return [...ids];
}

export function extractModuleDoubles(text, language) {
  if (!text || !language) return [];
  const patterns = MODULE_DOUBLE_PATTERNS[language] || [];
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

export function extractModuleImports(text, language) {
  if (!text || !language) return [];
  const clean = stripCommentsPreserveLines(text, language, { blankStrings: false });
  const modules = new Set();
  const addMod = (raw) => {
    const v = String(raw || "").trim();
    if (v) modules.add(v);
  };

  if (language === "rust") {
    for (const m of clean.matchAll(/\buse\s+((?:crate|super|[a-z][a-z0-9_]*)(?:::[a-zA-Z0-9_]+)+)(?:::\{([^}]+)\})?/g)) {
      const base = m[1];
      const parts = base.split("::");
      if (parts[0] === "std" || parts[0] === "alloc") continue;
      // Record module path (up to 4 lowercase path segments, stripping trailing PascalCase item name)
      const modSegs = parts.filter((seg, idx) => idx === 0 || /^[a-z][a-z0-9_]*$/.test(seg));
      if (modSegs.length >= 2) addMod(modSegs.slice(0, 4).join("::"));
      else if (parts.length >= 2) addMod(parts.slice(0, 2).join("::"));
      if (m[2]) {
        for (const sub of m[2].split(",")) {
          const item = sub.trim().split(/\s+as\s+/)[0].trim();
          if (!item || item === "self") continue;
          const subSegs = item.split("::").filter((seg) => /^[a-z][a-z0-9_]*$/.test(seg));
          if (subSegs.length > 0 && modSegs.length >= 1) {
            addMod([...modSegs, ...subSegs].slice(0, 4).join("::"));
          }
        }
      }
    }
    for (const m of clean.matchAll(/(?<![A-Za-z0-9_:]):?([a-z][a-z0-9_]*)::([a-z][a-z0-9_]*)::[A-Za-z_]/g)) {
      if (m[1] !== "std" && m[1] !== "alloc") addMod(`${m[1]}::${m[2]}`);
    }
  } else if (language === "typescript" || language === "javascript") {
    for (const m of clean.matchAll(/\b(?:import|export)\s+(?:type\s+)?[^;]{1,500}?\bfrom\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1] || m[2];
      if (spec && (spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("~/") || spec.startsWith("src/"))) {
        addMod(spec);
      }
    }
  } else if (language === "go") {
    for (const m of clean.matchAll(/(?:^|\s)["']([a-z0-9.-]+\/[^"']+)["']/gm)) addMod(m[1]);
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
    for (const m of clean.matchAll(/^\s*#include\s*"([^"]+)"/gm)) addMod(m[1]);
  } else if (language === "ruby") {
    for (const m of clean.matchAll(/\brequire_relative\s+["']([^"']+)["']/g)) addMod(m[1]);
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

export function extractInterfaceDoubles(text, language) {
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
    const body = lines.slice(startIdx, endIdx + 1).join("\n");
    const sketch = computeStructuralSketch(body, language);
    impls.push({
      interface: iface,
      type: ty,
      line: startIdx + 1,
      end_line: endIdx + 1,
      loc: endIdx - startIdx + 1,
      control_flow: countControlFlow(body),
      token_count: sketch.token_count,
      shingles: sketch.shingles,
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
        pushImpl(m[2], m[1], typeIdx, findBalancedEnd(lines, typeIdx));
      }
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (language === "rust") {
      const m = line.match(/^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+([A-Za-z0-9_:]+(?:<[^>]*>)?)\s+for\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (m) pushImpl(m[1], m[2], i, findBalancedEnd(lines, i));
    } else if (language === "go") {
      const varM = line.match(
        /^\s*var\s+_\s+(?:[A-Za-z0-9_]+\.)?([A-Z][A-Za-z0-9_]*)\s*=\s*(?:\(\*([A-Za-z_][A-Za-z0-9_]*)\)\s*\(\s*nil\s*\)|&?([A-Za-z_][A-Za-z0-9_]*)\s*\{)/,
      );
      if (varM) {
        const tyName = varM[2] || varM[3];
        // Measure actual struct definition + all receiver methods for this Go double type
        let totalLoc = 0;
        let totalCf = 0;
        const bodyParts = [];
        const escapedTy = tyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const structRe = new RegExp(`^\\s*type\\s+${escapedTy}\\s+struct\\b`);
        const methodRe = new RegExp(`^\\s*func\\s*\\([^)]*\\*?${escapedTy}\\b[^)]*\\)\\s*[A-Za-z_]`);
        for (let k = 0; k < lines.length; k += 1) {
          if (structRe.test(lines[k])) {
            const end = findBalancedEnd(lines, k);
            totalLoc += end - k + 1;
            bodyParts.push(lines.slice(k, end + 1).join("\n"));
            k = end;
          } else if (methodRe.test(lines[k])) {
            const end = findFunctionBodyEnd(lines, k);
            totalLoc += end - k + 1;
            const mBody = lines.slice(k, end + 1).join("\n");
            totalCf += countControlFlow(mBody);
            bodyParts.push(mBody);
            k = end;
          }
        }
        pushImpl(varM[1], tyName, i, i);
        if (totalLoc > 0 && impls.length > 0) {
          const last = impls[impls.length - 1];
          last.loc = totalLoc;
          last.control_flow = totalCf;
          const sketch = computeStructuralSketch(bodyParts.join("\n"), language, { stripHeader: false });
          last.token_count = sketch.token_count;
          last.shingles = sketch.shingles;
        }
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
      const m = line.match(/\bclass\s+([A-Z][A-Za-z0-9_$]*)(?:<[^>]*>)?\s+(?:extends\s+([A-Z][A-Za-z0-9_$.<>]*))?\s*(?:implements\s+([A-Za-z0-9_$,.<>\s]+?))?\s*\{/);
      if (m && (m[2] || m[3])) {
        const end = findBalancedEnd(lines, i);
        if (m[2]) pushImpl(m[2], m[1], i, end);
        if (m[3]) for (const p of m[3].split(",")) pushImpl(p, m[1], i, end);
      }
    } else if (language === "java" || language === "php") {
      const m = line.match(/\bclass\s+([A-Z][A-Za-z0-9_]*)(?:<[^>]*>)?\s+(?:extends\s+([A-Za-z0-9_.\\<>]+))?\s*(?:implements\s+([A-Za-z0-9_.\\,<>\s]+?))?\s*\{/);
      if (m && (m[2] || m[3])) {
        const end = findBalancedEnd(lines, i);
        if (m[2]) pushImpl(m[2], m[1], i, end);
        if (m[3]) for (const p of m[3].split(",")) pushImpl(p, m[1], i, end);
      }
    } else if (language === "kotlin" || language === "csharp" || language === "swift") {
      const m = line.match(/\b(?:class|struct|actor|object)\s+([A-Z][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\([^)]*\))?\s*:\s*([A-Za-z0-9_.,<>()\s]+?)\s*(?:\{|where\b|$)/);
      if (m && m[2]) {
        const end = findBalancedEnd(lines, i);
        for (const p of m[2].split(",")) pushImpl(p, m[1], i, end);
      }
    } else if (language === "python") {
      const m = line.match(/^\s*class\s+([A-Z][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*:/);
      if (m) {
        const end = findPythonBlockEnd(lines, i);
        for (const p of m[2].split(",")) pushImpl(p, m[1], i, end);
      }
    } else if (language === "ruby") {
      const m = line.match(/^\s*class\s+([A-Z][A-Za-z0-9_]*)\s*<\s*([A-Z][A-Za-z0-9_:]+)/);
      if (m) pushImpl(m[2], m[1], i, findRubyEnd(lines, i));
    } else if (language === "cpp") {
      const m = line.match(/\b(?:class|struct)\s+([A-Z][A-Za-z0-9_]*)\s*:\s*(?:(?:public|protected|private)\s+)?([A-Za-z0-9_:<>,\s]+?)\s*\{/);
      if (m) {
        const end = findBalancedEnd(lines, i);
        for (const p of m[2].split(",")) pushImpl(p.replace(/\b(?:public|protected|private|virtual)\b/g, ""), m[1], i, end);
      }
    }
  }
  return impls;
}

export function extractSpannedSymbols(text, language, { skipLineRanges = [], includeSketches = false } = {}) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const lines = code.split(/\r?\n/);
  const symbols = [];
  const insideSkipped = (line1) => skipLineRanges.some((r) => line1 >= r.start && line1 <= r.end);

  const pushSym = (name, kind, startIdx, endIdx, isPublic, { isMethod = false } = {}) => {
    if (!name || name.length < 2 || insideSkipped(startIdx + 1)) return;
    const bodyText = lines.slice(startIdx, endIdx + 1).join("\n");
    const controlFlow = kind === "fn" ? countControlFlow(bodyText) : 0;
    const verifications = kind === "fn" ? countVerifications(bodyText, language) : { state: 0, interaction: 0, total: 0 };
    const sketch = includeSketches && kind === "fn" ? computeStructuralSketch(bodyText, language) : null;
    symbols.push({
      name,
      kind,
      pub: Boolean(isPublic),
      is_method: isMethod,
      line: startIdx + 1,
      end_line: endIdx + 1,
      loc: endIdx - startIdx + 1,
      control_flow: controlFlow,
      fixture_kind: controlFlow >= 3 ? "logic" : "data",
      verifications,
      calls: kind === "fn" ? extractCallsFromCode(bodyText) : [],
      ...(sketch ? { token_count: sketch.token_count, shingles: sketch.shingles } : {}),
    });
  };

  const rustImplRanges = [];
  if (language === "rust") {
    for (let k = 0; k < lines.length; k += 1) {
      if (/^\s*(?:unsafe\s+)?impl(?:\s*<[^>]*>)?\b/.test(lines[k])) {
        const end = findBalancedEnd(lines, k);
        rustImplRanges.push({ start: k + 1, end: end + 1 });
      }
    }
  }
  const insideRustImpl = (line1) => rustImplRanges.some((r) => line1 > r.start && line1 <= r.end);

  for (let i = 0; i < lines.length; i += 1) {
    if (insideSkipped(i + 1)) continue;
    const line = lines[i];

    if (language === "rust") {
      const prev = `${lines[i - 1] || ""} ${lines[i - 2] || ""}`;
      if (/#\[\s*(?:[\w:]+::)?(?:test|rstest|test_case)\b/.test(prev)) continue;
      const fnM = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/);
      if (fnM) {
        const end = findFunctionBodyEnd(lines, i);
        const sigText = lines.slice(i, Math.min(end, i + 4) + 1).join(" ");
        const hasSelfParam = /\(\s*(?:&(?:mut\s+)?self|mut\s+self|self)\b/.test(sigText);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]), { isMethod: hasSelfParam || insideRustImpl(i + 1) });
        i = end;
        continue;
      }
      const tyM = line.match(/^\s*(pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) pushSym(tyM[2], "type", i, findBalancedEnd(lines, i), Boolean(tyM[1]));
    } else if (language === "typescript" || language === "javascript") {
      const fnM = line.match(/^\s*(export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/);
      if (fnM) {
        const end = findFunctionBodyEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]));
        i = end;
        continue;
      }
      const arrowM = line.match(
        /^\s*(export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>/,
      );
      if (arrowM) {
        const end = findFunctionBodyEnd(lines, i, { isArrow: true });
        pushSym(arrowM[2], "fn", i, end, Boolean(arrowM[1]));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*(export\s+(?:default\s+)?)?(?:class|interface)\s+([A-Z][A-Za-z0-9_$]*)\b/);
      if (clsM) {
        pushSym(clsM[2], "type", i, findBalancedEnd(lines, i), Boolean(clsM[1]));
        continue;
      }
      const valM = line.match(/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
      if (valM) pushSym(valM[1], "val", i, i, true);
    } else if (language === "go") {
      const fnM = line.match(/^\s*func\s+(\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM && !fnM[2].startsWith("Test")) {
        const end = findFunctionBodyEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, /^[A-Z]/.test(fnM[2]), { isMethod: Boolean(fnM[1]) });
        i = end;
        continue;
      }
      const tyM = line.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/);
      if (tyM) pushSym(tyM[1], "type", i, findBalancedEnd(lines, i), /^[A-Z]/.test(tyM[1]));
    } else if (language === "python") {
      const fnM = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM && !fnM[2].startsWith("test_")) {
        const end = findPythonBlockEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, !fnM[2].startsWith("_"));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (clsM) pushSym(clsM[1], "type", i, findPythonBlockEnd(lines, i), !clsM[1].startsWith("_"));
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
        const end = findFunctionBodyEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, /\bpublic\b/.test(line) || language === "kotlin");
        i = end;
        continue;
      }
      const tyM = line.match(/\b(?:class|interface|struct|record|enum|actor|object|trait)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (tyM) pushSym(tyM[1], "type", i, findBalancedEnd(lines, i), /\bpublic\b/.test(line) || language === "kotlin");
    } else if (language === "ruby") {
      const fnM = line.match(/^\s*def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_!?]*)\b/);
      if (fnM && !fnM[1].startsWith("test_")) {
        const end = findRubyEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, !fnM[1].startsWith("_"));
        i = end;
        continue;
      }
      const clsM = line.match(/^\s*(?:class|module)\s+([A-Z][A-Za-z0-9_]*)\b/);
      if (clsM) pushSym(clsM[1], "type", i, findRubyEnd(lines, i), true);
    } else if (language === "c" || language === "cpp") {
      const fnM = line.match(/^(?:static\s+|inline\s+|virtual\s+)?[A-Za-z_][A-Za-z0-9_:*&<>\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const\s*)?\{/);
      if (fnM && !fnM[1].startsWith("test_")) {
        const end = findFunctionBodyEnd(lines, i);
        pushSym(fnM[1], "fn", i, end, !line.trimStart().startsWith("static"));
        i = end;
      }
    } else if (language === "zig") {
      const fnM = line.match(/^\s*(pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM) {
        const end = findFunctionBodyEnd(lines, i);
        pushSym(fnM[2], "fn", i, end, Boolean(fnM[1]));
        i = end;
      }
    }
  }
  return symbols;
}

export function extractTestCases(testText, language) {
  if (!testText || !language) return [];
  const spans = collectTestSpans(testText, language);
  if (spans.length === 0) return [];
  const rawLines = testText.split(/\r?\n/);
  const codeLines = stripCommentsPreserveLines(testText, language, { blankStrings: true }).split(/\r?\n/);

  return spans.map((sp) => {
    const rawSlice = rawLines.slice(sp.line - 1, sp.line - 1 + sp.lines).join("\n");
    const codeSlice = codeLines.slice(sp.line - 1, sp.line - 1 + sp.lines).join("\n");
    const header = rawLines.slice(Math.max(0, sp.line - 4), sp.line + 1).join("\n");
    const ownLine = rawLines[sp.line - 1] || "";
    const sketch = computeStructuralSketch(codeSlice, language);
    return {
      name: sp.name,
      line: sp.line,
      end_line: sp.line + sp.lines - 1,
      loc: sp.lines,
      has_loop: hasLoopOrParameterized(codeSlice, header, ownLine),
      verifications: countVerifications(codeSlice, language),
      resources: extractResourceTouches(rawSlice, language),
      calls: extractCallsFromCode(codeSlice),
      refs: extractIdentifierTokens(codeSlice),
      token_count: sketch.token_count,
      shingles: sketch.shingles,
    };
  });
}
