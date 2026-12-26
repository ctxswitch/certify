/**
 * Language-general deterministic test-hygiene and double-binding extractors:
 *  1. Shared-state / mock lifecycle hygiene (unreset module-scoped mocks/state across tests)
 *  2. Unpaired environment / global / timer mutations (manual mutations without teardown restore)
 *  3. Detailed module-double bindings (target + partial/overridden symbols) for DOUBLES x IMPORTS reachability
 *  4. Full import specs (local + external modules and imported symbol lists) for transitive SUT reachability
 */

import {
  findBalancedEnd,
  stripCommentsPreserveLines,
} from "./lexer.mjs";

function sliceSpan(lines, startIdx, endIdx) {
  return lines.slice(startIdx, endIdx + 1).join("\n");
}

function collectJsLifecycleBlocks(codeLines, hookNames) {
  const bodies = [];
  const re = new RegExp(`^\\s*(?:${hookNames.join("|")})\\s*\\(`);
  for (let i = 0; i < codeLines.length; i += 1) {
    if (!re.test(codeLines[i])) continue;
    const end = findBalancedEnd(codeLines, i, "(", ")");
    bodies.push({ start: i + 1, end: end + 1, text: sliceSpan(codeLines, i, end) });
    i = end;
  }
  return bodies;
}

function collectJsFinallyBlocks(codeLines) {
  const bodies = [];
  for (let i = 0; i < codeLines.length; i += 1) {
    if (!/\bfinally\s*\{/.test(codeLines[i])) continue;
    const end = findBalancedEnd(codeLines, i, "{", "}");
    bodies.push({ start: i + 1, end: end + 1, text: sliceSpan(codeLines, i, end) });
  }
  return bodies;
}

function extractJsModuleMockHandles(codeLines, skipRanges) {
  const insideSkip = (line1) => skipRanges.some((r) => line1 >= r.start && line1 <= r.end);
  const handles = new Map(); // name -> { name, line, kind }

  for (let i = 0; i < codeLines.length; i += 1) {
    const line1 = i + 1;
    if (insideSkip(line1)) continue;
    const line = codeLines[i];

    // Block form: const { a, b } = vi.hoisted(() => ({ a: vi.fn(), b: { current: ... } }))
    if (/\b(?:vi|jest)\.hoisted\s*\(/.test(line)) {
      const end = findBalancedEnd(codeLines, i, "(", ")");
      const block = sliceSpan(codeLines, i, end);
      for (const m of block.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:vi|jest)\.(?:fn|spyOn)\s*\(/g)) {
        if (!handles.has(m[1])) handles.set(m[1], { name: m[1], line: line1, kind: "mock_fn" });
      }
      for (const m of block.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*\{\s*current\s*:/g)) {
        if (!handles.has(m[1])) handles.set(m[1], { name: m[1], line: line1, kind: "mutable_ref" });
      }
      i = end;
      continue;
    }

    // Top-level (indent <= 2) mock/spy handles: const foo = vi.fn(...) / jest.fn(...) / sinon.stub(...)
    const topMock = line.match(/^\s{0,2}(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:vi|jest)\.(?:fn|spyOn)\s*\(|^\s{0,2}(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*sinon\.(?:stub|spy)\s*\(/);
    if (topMock) {
      const name = topMock[1] || topMock[2];
      if (name && !handles.has(name)) handles.set(name, { name, line: line1, kind: "mock_fn" });
    }
  }
  return [...handles.values()];
}

function isJsHandleHardResetInHooks(name, hookText) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `\\b${esc}\\s*\\.\\s*(?:mockReset|mockRestore|reset|resetBehavior|restore)\\s*\\(|\\b${esc}\\s*\\.\\s*current\\s*=`,
  ).test(hookText);
}

function isJsHandleResetInHooks(name, hookText) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `\\b${esc}\\s*\\.\\s*(?:mockReset|mockClear|mockRestore|mockResolvedValue(?:Once)?|mockReturnValue(?:Once)?|mockImplementation(?:Once)?|reset|resetHistory|resetBehavior|restore)\\s*\\(|\\b${esc}\\s*\\.\\s*current\\s*=`,
  ).test(hookText);
}

/**
 * Extract all declared module/file-scoped mock/spy handle names for test-level DOUBLES attribution.
 */
export function extractDeclaredMockHandles(text, language, testCases = []) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const codeLines = code.split(/\r?\n/);
  const testRanges = testCases.map((tc) => ({ start: tc.line, end: tc.end_line }));
  if (language === "typescript" || language === "javascript") {
    const hooks = collectJsLifecycleBlocks(codeLines, ["beforeEach", "afterEach", "beforeAll", "afterAll"]).map((b) => ({
      start: b.start,
      end: b.end,
    }));
    return extractJsModuleMockHandles(codeLines, [...testRanges, ...hooks]).map((h) => h.name);
  }
  if (language === "python") {
    const out = [];
    for (const line of codeLines) {
      if (/^\s/.test(line)) continue;
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:MagicMock|Mock|AsyncMock)\s*\(/);
      if (m) out.push(m[1]);
    }
    return out;
  }
  return [];
}

/**
 * Invariant 1: Detect module/file-scoped mock handles or mutable state shared across >= 2 tests
 * with either no per-test reset hook or a partial reset that omits declared handles.
 */
export function extractSharedStateHygiene(text, language, testCases = []) {
  if (!text || !language || testCases.length < 2) return null;
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const codeLines = code.split(/\r?\n/);
  const testRanges = testCases.map((tc) => ({ start: tc.line, end: tc.end_line }));

  if (language === "typescript" || language === "javascript") {
    const beforeBlocks = collectJsLifecycleBlocks(codeLines, ["beforeEach"]);
    const afterBlocks = collectJsLifecycleBlocks(codeLines, ["afterEach"]);
    const lifecycleText = [...beforeBlocks, ...afterBlocks].map((b) => b.text).join("\n");
    const skipRanges = [
      ...testRanges,
      ...beforeBlocks.map((b) => ({ start: b.start, end: b.end })),
      ...afterBlocks.map((b) => ({ start: b.start, end: b.end })),
    ];

    const handles = extractJsModuleMockHandles(codeLines, skipRanges);
    if (handles.length === 0) return null;

    const hasFullBlanketReset = /\b(?:vi|jest)\.(?:resetAllMocks|restoreAllMocks)\s*\(|\bsinon\.restore\s*\(/.test(
      lifecycleText,
    );
    const hasClearOnlyBlanket = /\b(?:vi|jest)\.clearAllMocks\s*\(/.test(lifecycleText);
    const hasLifecycleHook = beforeBlocks.length > 0 || afterBlocks.length > 0;
    const allTestsText = testCases.map((tc) => sliceSpan(codeLines, tc.line - 1, tc.end_line - 1)).join("\n");

    // Track handles lacking adequate reset:
    //  - clearAllMocks() clears call history ONLY, NOT *Once queues (mockResolvedValueOnce / mockRejectedValueOnce / etc.)
    //  - mutable_ref boxes ({ current: ... }) are never reset by blanket mock calls
    const unreset = [];
    let anyClearOnlyOnce = false;
    for (const h of handles) {
      if (isJsHandleHardResetInHooks(h.name, lifecycleText)) continue;
      if (h.kind === "mock_fn") {
        if (hasFullBlanketReset) continue;
        const esc = h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const usesOnceInTests = new RegExp(
          `\\b${esc}\\s*\\.\\s*(?:mockResolvedValueOnce|mockRejectedValueOnce|mockReturnValueOnce|mockImplementationOnce)\\s*\\(`,
        ).test(allTestsText);
        if (usesOnceInTests) {
          if (hasClearOnlyBlanket) anyClearOnlyOnce = true;
          unreset.push({ ...h, once_queue: true });
          continue;
        }
        if (hasClearOnlyBlanket || isJsHandleResetInHooks(h.name, lifecycleText)) continue;
      } else if (isJsHandleResetInHooks(h.name, lifecycleText)) {
        continue;
      }
      unreset.push(h);
    }

    if (unreset.length === 0) return null;

    // Track which individual test cases reference each unreset handle (coupled tests)
    const activeUnreset = [];
    const coupledByTest = new Map();
    for (const h of unreset) {
      const esc = h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\b${esc}\\b`);
      const referencingTests = [];
      for (const tc of testCases) {
        const slice = sliceSpan(codeLines, tc.line - 1, tc.end_line - 1);
        if (re.test(slice)) {
          referencingTests.push(tc.name);
          const entry = coupledByTest.get(tc.name) || { name: tc.name, line: tc.line, handles: [] };
          entry.handles.push(h.name);
          coupledByTest.set(tc.name, entry);
        }
      }
      if (referencingTests.length >= 1) {
        activeUnreset.push({
          name: h.name,
          line: h.line,
          kind: h.once_queue ? "mock_once_queue" : h.kind,
          tests: referencingTests,
        });
      }
    }
    if (activeUnreset.length === 0) return null;

    const reason = !hasLifecycleHook
      ? "no_reset_hook"
      : anyClearOnlyOnce
        ? "clear_only_with_once_queue"
        : "partial_reset";
    return {
      reason,
      declared_count: handles.length,
      reset_count: handles.length - unreset.length,
      unreset_handles: activeUnreset,
      coupled_tests: [...coupledByTest.values()].sort((a, b) => a.line - b.line),
    };
  }

  if (language === "python") {
    const handles = [];
    for (let i = 0; i < codeLines.length; i += 1) {
      if (/^\s/.test(codeLines[i])) continue; // top-level only
      const m = codeLines[i].match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:MagicMock|Mock|AsyncMock)\s*\(/);
      if (m) handles.push({ name: m[1], line: i + 1, kind: "mock_fn" });
    }
    if (handles.length === 0) return null;
    const hasSetup = /\bdef\s+(?:setUp|tearDown)\s*\(|@pytest\.fixture\s*\([^)]*autouse\s*=\s*True/.test(code);
    const unreset = handles.filter((h) => {
      const esc = h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return !new RegExp(`\\b${esc}\\.reset_mock\\s*\\(`).test(code);
    });
    if (unreset.length === 0) return null;
    return {
      reason: hasSetup ? "partial_reset" : "no_reset_hook",
      declared_count: handles.length,
      reset_count: handles.length - unreset.length,
      unreset_handles: unreset,
    };
  }

  if (language === "go") {
    // Package-level mutable var (excluding `var _ Iface = ...` interface checks) mutated inside >= 2 tests without Cleanup/defer
    const pkgVars = [];
    for (let i = 0; i < codeLines.length; i += 1) {
      const m = codeLines[i].match(/^var\s+([A-Za-z][A-Za-z0-9_]*)\s+(?!_)/);
      if (m && m[1] !== "_") pkgVars.push({ name: m[1], line: i + 1, kind: "pkg_var" });
    }
    if (pkgVars.length === 0) return null;
    const mutatedAcrossTests = [];
    const coupledByTest = new Map();
    for (const v of pkgVars) {
      const esc = v.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const assignRe = new RegExp(`\\b${esc}\\s*(?:=|\\[[^\\]]+\\]\\s*=|\\.[A-Za-z_][A-Za-z0-9_]*\\s*=)`);
      const mutatingTests = [];
      let testsWithoutRestore = 0;
      for (const tc of testCases) {
        const body = sliceSpan(codeLines, tc.line - 1, tc.end_line - 1);
        if (assignRe.test(body)) {
          mutatingTests.push(tc);
          if (!/\b(?:defer|t\.Cleanup)\b/.test(body)) testsWithoutRestore += 1;
        }
      }
      if (mutatingTests.length >= 2 && testsWithoutRestore >= 1) {
        mutatedAcrossTests.push({ ...v, tests: mutatingTests.map((t) => t.name) });
        for (const tc of mutatingTests) {
          const entry = coupledByTest.get(tc.name) || { name: tc.name, line: tc.line, handles: [] };
          entry.handles.push(v.name);
          coupledByTest.set(tc.name, entry);
        }
      }
    }
    if (mutatedAcrossTests.length === 0) return null;
    return {
      reason: "no_reset_hook",
      declared_count: pkgVars.length,
      reset_count: pkgVars.length - mutatedAcrossTests.length,
      unreset_handles: mutatedAcrossTests,
      coupled_tests: [...coupledByTest.values()].sort((a, b) => a.line - b.line),
    };
  }

  if (language === "rust") {
    const statics = [];
    for (let i = 0; i < codeLines.length; i += 1) {
      const line = codeLines[i];
      const m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?static\s+(?:mut\s+)?([A-Z_][A-Z0-9_]*)\s*:/);
      if (
        m &&
        (/\bstatic\s+mut\b/.test(line) ||
          /\b(?:Atomic\w*|Mutex|RwLock|RefCell|Cell|OnceLock|LazyLock|Lazy)\b/.test(line))
      ) {
        // Only flag OnceLock/LazyLock/Lazy when paired with interior mutability (Mutex/RwLock/Atomic/RefCell) or static mut
        const isInteriorMut = /\bstatic\s+mut\b|\b(?:Atomic\w*|Mutex|RwLock|RefCell|Cell)\b/.test(line);
        if (isInteriorMut) statics.push({ name: m[1], line: i + 1, kind: "mutable_static" });
      }
    }
    if (statics.length === 0) return null;
    const mutated = [];
    const coupledByTest = new Map();
    for (const s of statics) {
      const esc = s.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`\\b${esc}\\b`);
      const mutRe = new RegExp(
        `\\b${esc}\\b[^;\\n]*(?:\\.store\\s*\\(|\\.fetch_|\\.swap\\s*\\(|\\.lock\\s*\\(|\\.write\\s*\\(|\\.borrow_mut\\s*\\(|=)`,
      );
      const hittingTests = [];
      let anyMut = false;
      for (const tc of testCases) {
        const body = sliceSpan(codeLines, tc.line - 1, tc.end_line - 1);
        if (re.test(body)) {
          hittingTests.push(tc);
          if (mutRe.test(body)) anyMut = true;
        }
      }
      // Skip pure serialization locks (Mutex<()> used solely as an env lock with no state mutation inside)
      if (hittingTests.length >= 2 && anyMut && !/\bMutex\s*<\s*\(\s*\)\s*>/.test(codeLines[s.line - 1])) {
        mutated.push({ ...s, tests: hittingTests.map((t) => t.name) });
        for (const tc of hittingTests) {
          const entry = coupledByTest.get(tc.name) || { name: tc.name, line: tc.line, handles: [] };
          entry.handles.push(s.name);
          coupledByTest.set(tc.name, entry);
        }
      }
    }
    if (mutated.length === 0) return null;
    return {
      reason: "no_reset_hook",
      declared_count: statics.length,
      reset_count: 0,
      unreset_handles: mutated,
      coupled_tests: [...coupledByTest.values()].sort((a, b) => a.line - b.line),
    };
  }

  return null;
}

/**
 * Invariant 2: Detect manual environment, global, or fake-timer mutations without a paired
 * teardown restore (afterEach/afterAll/finally/defer/t.Cleanup/tearDown).
 * Auto-restoring primitives (Go t.Setenv/t.Chdir/t.TempDir, pytest monkeypatch) are never flagged.
 */
export function extractUnpairedEnvMutations(text, language, testCases = []) {
  if (!text || !language) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const codeLines = code.split(/\r?\n/);
  const issues = [];

  const testForLine = (lineNo) => {
    for (const tc of testCases) {
      if (lineNo >= tc.line && lineNo <= tc.end_line) return tc.name;
    }
    return "<setup>";
  };

  const pushAllOccurrences = (re, kind, detail) => {
    const seenOwner = new Set();
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!re.test(codeLines[i])) continue;
      const lineNo = i + 1;
      const owner = testForLine(lineNo);
      if (seenOwner.has(owner)) continue;
      seenOwner.add(owner);
      issues.push({ kind, test_name: owner, line: lineNo, detail });
    }
  };

  if (language === "typescript" || language === "javascript") {
    const afterText = collectJsLifecycleBlocks(codeLines, ["afterEach", "afterAll"]).map((b) => b.text).join("\n");
    const finallyText = collectJsFinallyBlocks(codeLines).map((b) => b.text).join("\n");
    const teardownText = `${afterText}\n${finallyText}`;

    // 1. Fake timers without guaranteed teardown restore (afterEach/afterAll/finally)
    const fakeTimerRe = /\b(?:vi|jest|sinon)\.useFakeTimers\s*\(/;
    if (fakeTimerRe.test(code)) {
      const realInTeardown = /\b(?:vi|jest)\.useRealTimers\s*\(|\bclock\.restore\s*\(|\bsinon\.restore\s*\(/.test(
        teardownText,
      );
      if (!realInTeardown) {
        pushAllOccurrences(
          fakeTimerRe,
          "unpaired_fake_timers",
          "useFakeTimers() called without useRealTimers() in afterEach/afterAll/finally",
        );
      }
    }

    // 2. vi.stubGlobal without vi.unstubAllGlobals in teardown
    const stubGlobalRe = /\bvi\.stubGlobal\s*\(/;
    if (stubGlobalRe.test(code)) {
      const unstubbed = /\bvi\.unstubAllGlobals\s*\(/.test(teardownText);
      if (!unstubbed) {
        pushAllOccurrences(
          stubGlobalRe,
          "unrestored_global_stub",
          "vi.stubGlobal() called without vi.unstubAllGlobals() in afterEach/afterAll/finally",
        );
      }
    }

    // 3. Object.defineProperty on window/globalThis/global/document/navigator or direct window.location mutation
    const globalDefRe =
      /\bObject\.defineProperty\s*\(\s*(?:window|globalThis|global|document|navigator)\b|\b(?:window|globalThis)\.location\s*=/;
    if (globalDefRe.test(code)) {
      const restored =
        /\bObject\.defineProperty\s*\(\s*(?:window|globalThis|global|document|navigator)\b|\bdelete\s+(?:window|globalThis)\b|\b(?:window|globalThis)\.location\s*=|\bvi\.unstubAllGlobals\s*\(/.test(
          teardownText,
        );
      if (!restored) {
        pushAllOccurrences(
          globalDefRe,
          "unrestored_global_mutation",
          "Global/window property mutated without restore in afterEach/afterAll/finally",
        );
      }
    }

    // 4. process.env mutation without teardown restore
    const envRe = /\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=|\bdelete\s+process\.env\b/;
    if (envRe.test(code)) {
      const restored = /\bprocess\.env\b|\bvi\.unstubAllEnvs\s*\(/.test(teardownText);
      if (!restored) {
        pushAllOccurrences(
          envRe,
          "unrestored_env_mutation",
          "process.env mutated without restore in afterEach/afterAll/finally",
        );
      }
    }
    return issues;
  }

  if (language === "go") {
    // Note: t.Setenv / t.Chdir auto-restore; flag os.Setenv / os.Unsetenv / os.Chdir per-test when THAT test lacks defer/t.Cleanup
    const envRe = /\bos\.(?:Setenv|Unsetenv|Chdir)\s*\(/;
    const seenOwner = new Set();
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!envRe.test(codeLines[i])) continue;
      const lineNo = i + 1;
      const owner = testForLine(lineNo);
      if (seenOwner.has(owner)) continue;
      const tc = testCases.find((t) => t.name === owner);
      const scopeText = tc ? sliceSpan(codeLines, tc.line - 1, tc.end_line - 1) : code;
      if (/\b(?:defer|t\.Cleanup)\b/.test(scopeText)) continue;
      seenOwner.add(owner);
      issues.push({
        kind: "unrestored_env_mutation",
        test_name: owner,
        line: lineNo,
        detail: "os.Setenv/Unsetenv/Chdir called without defer or t.Cleanup restore in test",
      });
    }
    return issues;
  }

  if (language === "rust") {
    // Flag std::env::{set_var, remove_var, set_current_dir} unless inside a Drop-guarded helper (`impl Drop`)
    const envRe = /\b(?:std::)?env::(?:set_var|remove_var|set_current_dir)\s*\(/;
    const hasDropGuard = /\bimpl\s+Drop\s+for\b/.test(code);
    const seenOwner = new Set();
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!envRe.test(codeLines[i])) continue;
      const lineNo = i + 1;
      const owner = testForLine(lineNo);
      if (seenOwner.has(owner)) continue;
      if (owner === "<setup>" && hasDropGuard) continue;
      const tc = testCases.find((t) => t.name === owner);
      if (tc && hasDropGuard) {
        // Test delegates env cleanup to file-local RAII Drop guard — only skip if mutation is inside Drop/guard helper, not raw in test
        seenOwner.add(owner);
        issues.push({
          kind: "unrestored_env_mutation",
          test_name: owner,
          line: lineNo,
          detail: "Raw std::env mutation inside test body (skips restore on panic; wrap in Drop guard)",
        });
        continue;
      }
      seenOwner.add(owner);
      issues.push({
        kind: "unrestored_env_mutation",
        test_name: owner,
        line: lineNo,
        detail: "std::env mutation without Drop guard restore (leaks process env on panic or exit)",
      });
    }
    return issues;
  }

  if (language === "python") {
    // Note: pytest monkeypatch auto-restores; only flag raw os.environ/os.putenv/os.chdir without finally/tearDown
    const envRe = /\bos\.environ\s*\[[^\]]+\]\s*=|\bos\.(?:putenv|unsetenv|chdir)\s*\(/;
    if (envRe.test(code) && !/\b(?:finally\s*:|def\s+tearDown\s*\()/.test(code)) {
      pushAllOccurrences(envRe, "unrestored_env_mutation", "os.environ/os.chdir mutated without tearDown or finally restore");
    }
    return issues;
  }

  if (language === "java" || language === "kotlin") {
    const envRe = /\bSystem\.(?:setProperty|clearProperty)\s*\(/;
    if (envRe.test(code) && !/@(?:AfterEach|After)\b|\bfinally\s*\{/.test(code)) {
      pushAllOccurrences(envRe, "unrestored_env_mutation", "System.setProperty called without @AfterEach/@After or finally restore");
    }
    return issues;
  }

  if (language === "csharp") {
    const envRe = /\bEnvironment\.SetEnvironmentVariable\s*\(/;
    if (envRe.test(code) && !/\[\s*TearDown\b|\bDispose\s*\(|\bfinally\s*\{/.test(code)) {
      pushAllOccurrences(envRe, "unrestored_env_mutation", "Environment.SetEnvironmentVariable called without TearDown/Dispose/finally restore");
    }
    return issues;
  }

  if (language === "ruby") {
    const envRe = /\bENV\s*\[[^\]]+\]\s*=|\bENV\.delete\s*\(/;
    if (envRe.test(code) && !/\b(?:ensure|after)\b/.test(code)) {
      pushAllOccurrences(envRe, "unrestored_env_mutation", "ENV mutated without ensure/after restore");
    }
    return issues;
  }

  if (language === "php") {
    const envRe = /\bputenv\s*\(|\$_ENV\s*\[[^\]]+\]\s*=/;
    if (envRe.test(code) && !/\b(?:tearDown|finally)\b/.test(code)) {
      pushAllOccurrences(envRe, "unrestored_env_mutation", "putenv/$_ENV mutated without tearDown or finally restore");
    }
  }

  return issues;
}

/**
 * Invariant 4a: Extract all module import specs (local + external) with their imported symbol names.
 * Used to walk transitive SUT import closures against DOUBLES targets.
 */
export function extractAllImportSpecs(text, language) {
  if (!text || !language) return [];
  const clean = stripCommentsPreserveLines(text, language, { blankStrings: false });
  const byMod = new Map(); // `${kind}::${module}` -> { module, is_reexport, symbols: Set }

  const add = (mod, syms, isReexport = false) => {
    const key = String(mod || "").trim();
    if (!key) return;
    const mapKey = `${isReexport ? "re" : "im"}::${key}`;
    const entry = byMod.get(mapKey) || { module: key, is_reexport: isReexport, symbols: new Set() };
    for (const s of syms) {
      const v = String(s || "").trim();
      if (v) entry.symbols.add(v);
    }
    byMod.set(mapKey, entry);
  };

  if (language === "typescript" || language === "javascript") {
    // import/export ... from "mod" (clause before `from` never contains quotes or semicolons)
    const re = /\b(import|export)\s+(?!type\b)([^;"']{1,600}?)\bfrom\s*["']([^"']+)["']/g;
    for (const m of clean.matchAll(re)) {
      const isReexport = m[1] === "export";
      const clause = m[2].trim();
      const mod = m[3];
      const syms = [];
      if (clause.startsWith("*")) {
        syms.push("*");
      } else {
        // Named imports/exports: { a, b as c, default as PageHeader, type Foo }
        const braceM = clause.match(/\{([\s\S]*?)\}/);
        if (braceM) {
          for (const part of braceM[1].split(",")) {
            const p = part.trim();
            if (!p || /^type\s+/.test(p)) continue;
            const asParts = p.split(/\s+as\s+/);
            const orig = asParts[0].trim();
            const alias = asParts[1] ? asParts[1].trim() : null;
            // For re-exports (`export { default as PageHeader }`), record the exported alias; for imports, record original
            if (isReexport && alias) syms.push(alias);
            else if (orig) syms.push(orig);
          }
        }
        // Default import before comma or brace: import Foo from ... / import Foo, { bar } from ...
        const beforeBrace = clause.split("{")[0].replace(/,/g, "").trim();
        if (beforeBrace && !beforeBrace.startsWith("*")) {
          syms.push("default");
          syms.push(beforeBrace);
        }
      }
      add(mod, syms.length > 0 ? syms : ["*"], isReexport);
    }
    // Side-effect imports: import "mod"
    for (const m of clean.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
      add(m[1], ["*"], false);
    }
    // Dynamic imports / require
    for (const m of clean.matchAll(/\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      add(m[1], ["*"], false);
    }
  } else if (language === "python") {
    for (const m of clean.matchAll(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+([^\n#]+)/gm)) {
      const syms = m[2]
        .replace(/[()]/g, "")
        .split(",")
        .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
        .filter(Boolean);
      add(m[1], syms.length > 0 ? syms : ["*"], false);
    }
    for (const m of clean.matchAll(/^\s*import\s+([A-Za-z0-9_.]+)/gm)) {
      add(m[1], ["*"], false);
    }
  } else if (language === "go") {
    for (const m of clean.matchAll(/(?:^|\n)\s*(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?["']([a-z0-9.-]+\/[^"']+)["']/g)) {
      const alias = m[1] && m[1] !== "import" && m[1] !== "_" && m[1] !== "." ? m[1] : null;
      const mod = m[2];
      const mapKey = `im::${mod}`;
      const entry = byMod.get(mapKey) || { module: mod, is_reexport: false, symbols: new Set(["*"]) };
      if (alias) entry.alias = alias;
      byMod.set(mapKey, entry);
    }
  } else if (language === "rust") {
    for (const m of clean.matchAll(/\buse\s+((?:crate|super|[a-z][a-z0-9_]*)(?:::[A-Za-z0-9_]+)+)/g)) {
      const parts = m[1].split("::");
      if (parts[0] === "std" || parts[0] === "alloc") continue;
      add(parts.slice(0, 2).join("::"), [parts[parts.length - 1]], false);
    }
  }

  return [...byMod.values()]
    .sort((a, b) => a.module.localeCompare(b.module) || Number(a.is_reexport) - Number(b.is_reexport))
    .map((e) => ({
      module: e.module,
      ...(e.alias ? { alias: e.alias } : {}),
      is_reexport: e.is_reexport,
      symbols: [...e.symbols].sort(),
    }));
}

/**
 * Invariant 4b: Extract detailed module-double bindings (target module, line, partial flag,
 * and specifically overridden exported symbols) so the graph can cross-check DOUBLES against
 * transitive SUT IMPORTS.
 */
export function extractModuleDoubleDetails(text, language) {
  if (!text || !language) return [];
  const clean = stripCommentsPreserveLines(text, language, { blankStrings: false });
  const lines = clean.split(/\r?\n/);
  const details = [];
  const seen = new Set();

  if (language === "typescript" || language === "javascript") {
    const re = /\b(?:vi|jest)\.mock\s*\(\s*["'`]([^"'`]+)["'`]/;
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(re);
      if (!m) continue;
      const target = m[1];
      const end = findBalancedEnd(lines, i, "(", ")");
      const body = sliceSpan(lines, i, end);
      const isPartial = /\b(?:importActual|requireActual)\b/.test(body);
      const symbols = new Set();

      // Extract top-level returned object keys of the mock factory itself (earliest outer `=> ({` or factory `return {`)
      const objStart = (() => {
        const arrowIdx = body.search(/=>\s*\(\s*\{/);
        const retIdx = body.search(/\breturn\s*\{/);
        if (arrowIdx >= 0 && (retIdx < 0 || arrowIdx < retIdx)) return body.indexOf("{", arrowIdx);
        if (retIdx >= 0) return body.indexOf("{", retIdx);
        return -1;
      })();
      if (objStart >= 0) {
        let depth = 0;
        let topLevel = "";
        for (let c = objStart + 1; c < body.length; c += 1) {
          const ch = body[c];
          if (ch === "{" || ch === "(" || ch === "[") {
            depth += 1;
            continue;
          }
          if (ch === "}" || ch === ")" || ch === "]") {
            if (depth === 0 && ch === "}") break;
            if (depth > 0) depth -= 1;
            continue;
          }
          if (depth === 0) topLevel += ch;
        }
        for (const part of topLevel.split(",")) {
          const trimmed = part.trim();
          if (!trimmed || trimmed.startsWith("...")) continue;
          const km = trimmed.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::|$)/);
          if (km && km[1] !== "default" && km[1] !== "__esModule") symbols.add(km[1]);
        }
      }

      const key = `${target}::${isPartial}::${[...symbols].sort().join(",")}`;
      if (seen.has(key)) {
        i = end;
        continue;
      }
      seen.add(key);
      details.push({
        target,
        line: i + 1,
        partial: isPartial,
        symbols: [...symbols].sort(),
      });
      i = end;
    }
    return details;
  }

  if (language === "python") {
    const patterns = [
      /@(?:mock\.)?patch(?:\.object)?\s*\(\s*["']([^"']+)["']/,
      /\bmonkeypatch\.setattr\s*\(\s*["']([^"']+)["']/,
    ];
    for (let i = 0; i < lines.length; i += 1) {
      for (const re of patterns) {
        const m = lines[i].match(re);
        if (!m) continue;
        const full = m[1];
        const parts = full.split(".");
        const target = parts.length >= 2 ? parts.slice(0, -1).join(".") : full;
        const sym = parts.length >= 2 ? parts[parts.length - 1] : null;
        const key = `${full}`;
        if (seen.has(key)) continue;
        seen.add(key);
        details.push({
          target,
          raw_target: full,
          line: i + 1,
          partial: Boolean(sym),
          symbols: sym ? [sym] : [],
        });
      }
    }
  }

  return details;
}

/**
 * Per-test structural smells grounded in xUnit Test Patterns (Meszaros):
 *  - Conditional Test Logic: branching `if`/`switch` inside a linear (non-loop) test body
 *    that is not a direct assertion/error guard.
 *  - Chained Test Scenarios: manual teardown (`unmount()`/`cleanup()`) mid-test chaining
 *    independent scenarios into one test body.
 */
export function extractPerTestSmells(text, language, testCases = []) {
  if (!text || !language || testCases.length === 0) return [];
  const code = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const codeLines = code.split(/\r?\n/);
  const out = [];

  for (const tc of testCases) {
    if (tc.has_loop) continue;
    const startIdx = Math.max(0, tc.line - 1);
    const endIdx = Math.min(codeLines.length - 1, (tc.end_line || tc.line + tc.loc - 1) - 1);

    // 1. Manual teardown / mid-test unmount chaining
    if (language === "typescript" || language === "javascript") {
      let unmountCount = 0;
      let firstUnmountLine = null;
      for (let i = startIdx; i <= endIdx; i += 1) {
        if (/(?:\.\s*|\b)unmount\d*\s*\(\s*\)|\bcleanup\s*\(\s*\)/.test(codeLines[i])) {
          unmountCount += 1;
          if (firstUnmountLine === null) firstUnmountLine = i + 1;
        }
      }
      if (unmountCount >= 1) {
        out.push({
          test_name: tc.name,
          kind: "manual_unmount_chain",
          line: firstUnmountLine,
          count: unmountCount,
          detail: `Calls unmount()/cleanup() ${unmountCount}x inside test body (likely chained scenarios)`,
        });
      }
    }

    // 2. Conditional Test Logic (non-assertion branching inside a linear test)
    const condRe =
      language === "python" || language === "ruby"
        ? /^\s*(?:if|unless)\s+/
        : language === "rust"
          ? /^\s*(?:if\s+|match\s+)/
          : language === "go"
            ? /^\s*(?:if\s+|switch\b)/
            : /\bif\s*\(|\bswitch\s*\(/;
    const assertGuardRe =
      language === "go"
        ? /\b(?:t|b)\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow|Skip|Skipf)\s*\(|\b(?:assert|require)\./
        : language === "rust"
          ? /\b(?:assert(?:_eq|_ne|_matches)?!|panic!|unreachable!)\s*\(/
          : /\b(?:throw|fail|assert|expect)\b|\bpytest\.fail\b|\bself\.fail\b/;

    // Collect nested inline closure/callback spans inside this test so mock handlers/interceptors don't trigger conditional_test_logic
    const closureRanges = [];
    for (let i = startIdx + 1; i <= endIdx; i += 1) {
      const ln = codeLines[i];
      const isClosureStart =
        language === "go"
          ? /\bfunc\s*\(/.test(ln)
          : language === "rust"
            ? /(?:^|[^|])\|[^|\n]*\|\s*(?:->[^{]+)?\{|\basync\s+(?:move\s+)?\{/.test(ln)
            : language === "typescript" || language === "javascript"
              ? /(?:=>\s*\{|\bfunction\s*\([^)]*\)\s*\{)/.test(ln) && !/^\s*(?:const|let|var)\s+/.test(ln)
              : false;
      if (!isClosureStart) continue;
      // Locate `{` of this closure
      let openLine = i;
      while (openLine <= Math.min(endIdx, i + 4) && !codeLines[openLine].includes("{")) openLine += 1;
      if (openLine <= endIdx && codeLines[openLine].includes("{")) {
        const closeLine = Math.min(endIdx, findBalancedEnd(codeLines, openLine, "{", "}"));
        if (closeLine > openLine) closureRanges.push({ start: openLine, end: closeLine });
      }
    }
    const insideClosure = (lineIdx) => closureRanges.some((r) => lineIdx > r.start && lineIdx < r.end);

    for (let i = startIdx + 1; i <= endIdx; i += 1) {
      if (!condRe.test(codeLines[i])) continue;
      if (insideClosure(i)) continue;
      // Ignore `if` inside an inline mock/helper callback defined inside the test
      const beforeBlock = sliceSpan(codeLines, startIdx, i);
      const isMockCallback = /mockImplementation\s*\([^)]*$/.test(beforeBlock.slice(-120));
      if (isMockCallback) continue;

      let branchSnippet = codeLines[i];
      if (language === "python" || language === "ruby") {
        branchSnippet = sliceSpan(codeLines, i, Math.min(endIdx, i + 3));
      } else {
        // Scan forward from `i` tracking () depth so `{` inside call args (e.g. `if err := fn(Opts{...}); err != nil {`) is skipped.
        let bodyOpenLine = -1;
        let bodyOpenCol = -1;
        let pDepth = 0;
        let bDepth = 0;
        for (let k = i; k <= Math.min(endIdx, i + 20) && bodyOpenLine < 0; k += 1) {
          const ln = codeLines[k];
          for (let c = 0; c < ln.length; c += 1) {
            const ch = ln[c];
            if (ch === "(") { pDepth += 1; continue; }
            if (ch === ")" && pDepth > 0) { pDepth -= 1; continue; }
            if (pDepth > 0) continue;
            if (ch === "{") {
              // Skip inline Go composite literal `[]T{...}` / `map[K]V{...}` / `Pkg.Struct{...}` on the condition line
              const tail = ln.slice(c + 1);
              if (language === "go" && tail.includes("}") && /\S/.test(tail.slice(tail.indexOf("}") + 1))) {
                bDepth += 1;
                continue;
              }
              if (bDepth === 0) {
                bodyOpenLine = k;
                bodyOpenCol = c;
                break;
              }
              bDepth += 1;
            } else if (ch === "}" && bDepth > 0) {
              bDepth -= 1;
            }
          }
        }
        if (bodyOpenLine >= 0) {
          const openLineText = codeLines[bodyOpenLine];
          const fakeLines = codeLines.slice(bodyOpenLine, endIdx + 1);
          fakeLines[0] = `${" ".repeat(bodyOpenCol)}${openLineText.slice(bodyOpenCol)}`;
          const relEnd = findBalancedEnd(fakeLines, 0, "{", "}");
          branchSnippet = sliceSpan(codeLines, i, Math.min(endIdx, bodyOpenLine + relEnd));
        } else {
          branchSnippet = sliceSpan(codeLines, i, Math.min(endIdx, i + 2));
        }
      }
      const hasAssert = assertGuardRe.test(branchSnippet);
      if (hasAssert) {
        // In Rust, `if let Some(x) = ... { assert!(...); }` WITHOUT an `else` silently skips assertions when None!
        const rustUncheckedIfLet =
          language === "rust" &&
          /^\s*if\s+let\b/.test(codeLines[i]) &&
          !/\belse\b/.test(branchSnippet) &&
          !/\b(?:panic!|unreachable!)\s*\(/.test(branchSnippet);
        if (!rustUncheckedIfLet) continue;
      }
      // In Go, skip idiomatic `if err != nil { return ... }` helper/closure guards
      if (language === "go" && /\berr\s*!=\s*nil\b/.test(codeLines[i])) continue;
      // In Rust, skip `let ... = if ...` value expressions
      if (language === "rust" && /^\s*let\s+/.test(codeLines[i])) continue;

      out.push({
        test_name: tc.name,
        kind: "conditional_test_logic",
        line: i + 1,
        count: 1,
        detail:
          language === "rust" && hasAssert && /^\s*if\s+let\b/.test(codeLines[i]) && !/\belse\b/.test(branchSnippet)
            ? "Unchecked `if let` without `else` in linear test (assertions inside silently skip on mismatch)"
            : "Conditional branch inside linear test body (execution path varies at runtime)",
      });
      break;
    }
  }

  return out;
}
