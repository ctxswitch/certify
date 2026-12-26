/**
 * Git-aware (.gitignore-respecting) file discovery, 13-language classification, and diff collection.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { globMatch, normalizeRelPath } from "../core/config.mjs";

const MAX_ANALYZE_BYTES = 2 * 1024 * 1024;

export const SKIP_DIRS = new Set([
  ".git",
  ".certify",
  ".clarity",
  ".cache",
  ".tools",
  ".next",
  ".nuxt",
  ".turbo",
  ".gradle",
  ".build",
  ".venv",
  "venv",
  "__pycache__",
  "node_modules",
  "target",
  "dist",
  "build",
  "vendor",
]);

const EXT_TO_LANG = new Map([
  [".rs", "rust"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".go", "go"],
  [".py", "python"],
  [".java", "java"],
  [".kt", "kotlin"],
  [".kts", "kotlin"],
  [".cs", "csharp"],
  [".c", "c"],
  [".h", "c"],
  [".cpp", "cpp"],
  [".cc", "cpp"],
  [".cxx", "cpp"],
  [".hpp", "cpp"],
  [".hh", "cpp"],
  [".hxx", "cpp"],
  [".rb", "ruby"],
  [".php", "php"],
  [".swift", "swift"],
  [".zig", "zig"],
]);

export function languageForFile(relPath) {
  const ext = path.posix.extname(normalizeRelPath(relPath)).toLowerCase();
  return EXT_TO_LANG.get(ext) || null;
}

export function isSupportedFile(relPath) {
  return languageForFile(relPath) !== null;
}

export function isTestFilePath(relPath, cfg = null) {
  const norm = normalizeRelPath(relPath);
  if (cfg && Array.isArray(cfg.suites) && cfg.suites.length > 0) {
    if (cfg.suites.some((s) => (s.test_paths || []).some((pat) => globMatch(norm, pat)))) {
      return true;
    }
  }

  const rawBase = path.posix.basename(norm);
  const lower = norm.toLowerCase();
  const base = rawBase.toLowerCase();
  const parts = lower.split("/");
  const lang = languageForFile(norm);

  if (parts.some((seg) => ["test", "tests", "__tests__", "e2e"].includes(seg))) {
    return true;
  }
  if (lang === "ruby" && parts.some((seg) => seg === "spec" || seg === "specs")) {
    return true;
  }

  if (parts.some((seg) => seg.endsWith(".tests") || seg.endsWith(".test") || seg.endsWith("tests"))) {
    if (lang === "csharp" || lang === "swift" || lang === "java" || lang === "kotlin") return true;
  }

  if (
    /\.(test|spec|e2e)\.[a-z0-9]+$/i.test(base) ||
    /^(test_|spec_).+\.[a-z0-9]+$/i.test(base) ||
    /_(test|spec)\.[a-z0-9]+$/i.test(base) ||
    /(?:Tests?|Specs?)\.(java|kt|kts|cs|php|swift)$/.test(rawBase) ||
    /[A-Za-z0-9_]IT\.(java|kt|kts)$/.test(rawBase)
  ) {
    return true;
  }

  return false;
}

const HELPER_DIR_SEGMENTS = new Set([
  "test_utils",
  "test-utils",
  "testutils",
  "test_helpers",
  "test-helpers",
  "testhelpers",
  "testutil",
  "fakes",
  "mocks",
  "__mocks__",
  "fixtures",
]);

const HELPER_BASENAME_RE =
  /^(?:helpers?|test_helpers?|testhelpers?|spec_helper|rails_helper|setup|conftest|harness|mock_?server|fake_[a-z0-9_]+|mod|lib)\.[a-z0-9]+$/i;
const HELPER_SUFFIX_RE = /(?:TestBase|TestSupport|TestCase|TestFixture|Fixture)\.(?:java|kt|kts|cs|php|swift)$/;

export function isTestHelperPath(relPath, cfg = null) {
  const norm = normalizeRelPath(relPath);
  const rawBase = path.posix.basename(norm);
  const lower = norm.toLowerCase();
  const parts = lower.split("/");
  const base = parts[parts.length - 1] || "";

  if (parts.some((seg) => HELPER_DIR_SEGMENTS.has(seg))) {
    return true;
  }

  if (HELPER_SUFFIX_RE.test(rawBase)) {
    return true;
  }

  if (isTestFilePath(norm, cfg)) {
    if (parts.includes("common") || parts.includes("support") || parts.includes("shared")) {
      return true;
    }
    if (HELPER_BASENAME_RE.test(base) && !/\.(test|spec|e2e)\.[a-z0-9]+$/i.test(base)) {
      return true;
    }
  }

  return false;
}

function stripRustCommentsAndStrings(text) {
  const out = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      while (i < len && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") { depth += 1; i += 2; }
        else if (text[i] === "*" && text[i + 1] === "/") { depth -= 1; i += 2; }
        else { if (text[i] === "\n") out.push("\n"); i += 1; }
      }
      continue;
    }
    if ((ch === "r" || (ch === "b" && next === "r")) && (text[i + (ch === "b" ? 2 : 1)] === "#" || text[i + (ch === "b" ? 2 : 1)] === '"')) {
      const start = i;
      let j = ch === "b" ? i + 2 : i + 1;
      let hashes = 0;
      while (j < len && text[j] === "#") { hashes += 1; j += 1; }
      if (j < len && text[j] === '"') {
        const closing = `"${"#".repeat(hashes)}`;
        const endIdx = text.indexOf(closing, j + 1);
        const stop = endIdx === -1 ? len : endIdx + closing.length;
        for (let k = start; k < stop; k += 1) if (text[k] === "\n") out.push("\n");
        out.push(" ");
        i = stop;
        continue;
      }
    }
    if (ch === '"' || (ch === "b" && next === '"')) {
      if (ch === "b") i += 1;
      i += 1;
      while (i < len) {
        if (text[i] === "\\") { if (text[i + 1] === "\n") out.push("\n"); i += 2; continue; }
        if (text[i] === "\n") out.push("\n");
        if (text[i] === '"') { i += 1; break; }
        i += 1;
      }
      out.push(" ");
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

function isRustCfgTestAttr(cleanedLine) {
  const re = /#\[\s*cfg\s*\(([^)]*)\)\s*\]/g;
  let m;
  while ((m = re.exec(cleanedLine)) !== null) {
    const withoutNot = m[1].replace(/\bnot\s*\([^)]*\)/g, "");
    if (/\btest\b/.test(withoutNot)) return true;
  }
  return false;
}

export function splitInlineTests(text, language) {
  const rawLines = text.split(/\r?\n/);
  const mask = new Array(rawLines.length).fill(false);

  if (language === "rust") {
    const stripped = stripRustCommentsAndStrings(text).split(/\r?\n/);
    let pendingCfg = false;
    let braceDepth = 0;
    for (let i = 0; i < rawLines.length; i += 1) {
      const cleaned = stripped[i] || "";
      const opens = (cleaned.match(/\{/g) || []).length;
      const closes = (cleaned.match(/\}/g) || []).length;
      if (braceDepth > 0) {
        mask[i] = true;
        braceDepth = Math.max(0, braceDepth + opens - closes);
        continue;
      }
      if (isRustCfgTestAttr(cleaned)) pendingCfg = true;
      if (pendingCfg) {
        mask[i] = true;
        if (opens > 0) {
          braceDepth = Math.max(0, opens - closes);
          pendingCfg = false;
        } else if (cleaned.includes(";") && !cleaned.trimStart().startsWith("#[")) {
          pendingCfg = false;
        }
      }
    }
  } else if (language === "zig") {
    let pending = false;
    let inBlock = false;
    let depth = 0;
    for (let i = 0; i < rawLines.length; i += 1) {
      const cleaned = rawLines[i].replace(/\/\/.*/g, "").replace(/"(?:\\.|[^"\\])*"/g, '""');
      if (!inBlock && /^\s*test\b(?:\s+"[^"]*"|\s+[A-Za-z_][A-Za-z0-9_]*)?\s*(?:\{|$)/.test(cleaned)) {
        pending = true;
      }
      if (pending || inBlock) {
        mask[i] = true;
        for (const ch of cleaned) {
          if (ch === "{") { depth += 1; inBlock = true; pending = false; }
          else if (ch === "}" && inBlock) { depth -= 1; if (depth <= 0) { inBlock = false; depth = 0; } }
        }
      }
    }
  } else {
    return { prodText: text, testText: null };
  }

  const prodLines = [];
  const testLines = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    if (mask[i]) testLines.push(rawLines[i]);
    else prodLines.push(rawLines[i]);
  }
  return {
    prodText: prodLines.join("\n"),
    testText: testLines.length > 0 ? testLines.join("\n") : null,
  };
}

export function gitChangedFiles(repoRoot, baseBranch) {
  const files = new Set();
  const commands = [
    ["diff", "--name-only", `${baseBranch}...HEAD`],
    ["diff", "--name-only"],
    ["diff", "--cached", "--name-only"],
    ["ls-files", "--others", "--exclude-standard"],
  ];
  for (const args of commands) {
    try {
      const out = execFileSync("git", args, {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      });
      for (const line of out.split(/\r?\n/)) {
        const norm = normalizeRelPath(line.trim());
        if (norm) files.add(norm);
      }
    } catch {
      // Branch or git metadata may not exist in fresh/non-git dirs
    }
  }
  return [...files]
    .filter((f) => {
      const full = path.join(repoRoot, f);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    })
    .sort();
}

function runGitText(repoRoot, args) {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return "";
  }
}

export function collectGitDiff(cfg, baseBranch) {
  const base = baseBranch || cfg.baseBranch || "main";
  const changedFiles = gitChangedFiles(cfg.repoRoot, base).filter((f) => !cfg.isIgnored(f));
  const untrackedRaw = runGitText(cfg.repoRoot, ["ls-files", "--others", "--exclude-standard"]);
  const untrackedFiles = untrackedRaw
    .split(/\r?\n/)
    .map((s) => normalizeRelPath(s.trim()))
    .filter((f) => f && !cfg.isIgnored(f))
    .sort();

  const sections = [];
  const branchDiff = runGitText(cfg.repoRoot, ["diff", `${base}...HEAD`]);
  if (branchDiff.trim()) sections.push(`# Branch diff (${base}...HEAD)\n${branchDiff}`);
  const stagedDiff = runGitText(cfg.repoRoot, ["diff", "--cached"]);
  if (stagedDiff.trim()) sections.push(`# Staged changes\n${stagedDiff}`);
  const unstagedDiff = runGitText(cfg.repoRoot, ["diff"]);
  if (unstagedDiff.trim()) sections.push(`# Unstaged working-tree changes\n${unstagedDiff}`);
  if (untrackedFiles.length > 0) {
    sections.push(`# Untracked files (inspect with read_file)\n${untrackedFiles.map((f) => `- ${f}`).join("\n")}\n`);
  }

  const prodFilesChanged = [];
  const testFilesChanged = [];
  const testHelperFilesChanged = [];
  for (const f of changedFiles) {
    if (!isSupportedFile(f)) continue;
    if (isTestHelperPath(f, cfg)) {
      testHelperFilesChanged.push(f);
    } else if (isTestFilePath(f, cfg)) {
      testFilesChanged.push(f);
    } else {
      const lang = languageForFile(f);
      if (lang === "rust" || lang === "zig") {
        const baseText = runGitText(cfg.repoRoot, ["show", `${base}:${f}`]);
        const curAbs = path.join(cfg.repoRoot, f);
        const curText = fs.existsSync(curAbs) ? fs.readFileSync(curAbs, "utf8") : "";
        if (baseText && curText) {
          const baseProd = splitInlineTests(baseText, lang).prodText.trim();
          const curProd = splitInlineTests(curText, lang).prodText.trim();
          if (baseProd === curProd) {
            testFilesChanged.push(f);
            continue;
          }
        }
      }
      prodFilesChanged.push(f);
    }
  }

  return {
    base_branch: base,
    changed_files: changedFiles,
    untracked_files: untrackedFiles,
    prod_files_changed: prodFilesChanged,
    test_files_changed: testFilesChanged,
    test_helper_files_changed: testHelperFilesChanged,
    diff: sections.join("\n"),
  };
}

export function walkRepoFiles(cfg, rootDir = cfg.repoRoot) {
  const isFullRepo = path.resolve(rootDir) === path.resolve(cfg.repoRoot);
  if (isFullRepo && fs.existsSync(path.join(cfg.repoRoot, ".git"))) {
    try {
      const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: cfg.repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      });
      const files = [];
      for (const raw of out.split("\0")) {
        if (!raw) continue;
        const rel = normalizeRelPath(raw);
        if (cfg.isIgnored(rel) || !isSupportedFile(rel)) continue;
        const abs = path.join(cfg.repoRoot, rel);
        try {
          const st = fs.statSync(abs);
          if (st.isFile() && st.size <= MAX_ANALYZE_BYTES) files.push(rel);
        } catch {
          // Deleted or unreadable entry
        }
      }
      return files.sort();
    } catch {
      // Fall back to filesystem walk
    }
  }

  const out = [];
  function walk(absDir) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const relDir = normalizeRelPath(path.relative(cfg.repoRoot, absDir));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || cfg.isIgnored(`${rel}/`)) continue;
        walk(path.join(absDir, entry.name));
      } else if (entry.isFile()) {
        if (!cfg.isIgnored(rel) && isSupportedFile(rel)) {
          try {
            if (fs.statSync(path.join(absDir, entry.name)).size <= MAX_ANALYZE_BYTES) {
              out.push(rel);
            }
          } catch {
            // Skip unreadable entry
          }
        }
      }
    }
  }
  walk(rootDir);
  return out;
}

export function collectTargetFiles(cfg, { targets = [], useDiff = false, scanAll = false, baseBranch = null } = {}) {
  const base = baseBranch || cfg.baseBranch;
  if (useDiff) {
    const selected = gitChangedFiles(cfg.repoRoot, base).filter(
      (rel) => !cfg.isIgnored(rel) && isSupportedFile(rel),
    );
    return { files: selected, scope: `diff:${base}` };
  }
  if (scanAll || targets.length === 0) {
    return { files: walkRepoFiles(cfg), scope: "all" };
  }

  const allFiles = walkRepoFiles(cfg);
  const selected = new Set();

  for (const rawTarget of targets) {
    const suite = cfg.suiteByName(rawTarget);
    if (suite) {
      for (const rel of allFiles) {
        if ([...suite.test_paths, ...suite.source_paths].some((pat) => globMatch(rel, pat))) {
          selected.add(rel);
        }
      }
      continue;
    }

    const norm = normalizeRelPath(rawTarget).replace(/\/+$/, "");
    const abs = path.resolve(cfg.repoRoot, norm);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      const relDir = normalizeRelPath(path.relative(cfg.repoRoot, abs));
      const isRoot = !relDir || relDir === ".";
      const prefix = isRoot ? "" : `${relDir}/`;
      for (const rel of allFiles) {
        if (isRoot || rel.startsWith(prefix)) selected.add(rel);
      }
    } else if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const rel = normalizeRelPath(path.relative(cfg.repoRoot, abs));
      if (!cfg.isIgnored(rel) && isSupportedFile(rel)) selected.add(rel);
    } else if (norm.includes("*") || norm.includes("?")) {
      for (const rel of allFiles) {
        if (globMatch(rel, norm)) selected.add(rel);
      }
    }
  }

  return { files: [...selected].sort(), scope: targets.join(",") };
}
