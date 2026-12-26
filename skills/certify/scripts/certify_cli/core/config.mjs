/**
 * Repository discovery, glob matching, and .certify/config.json loading.
 */

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_IGNORE_PATHS = [
  ".git/**",
  ".certify/**",
  ".clarity/**",
  ".agents/**",
  ".gemini/**",
  ".cache/**",
  "**/target/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.venv/**",
  "**/__pycache__/**",
  "**/vendor/**",
  "**/generated/**",
  "**/coverage/**",
];

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

export function updateCertifyConfig(cfg, mutator) {
  if (!cfg.exists) return null;
  const raw = JSON.parse(fs.readFileSync(cfg.configPath, "utf8"));
  const result = mutator(raw);
  writeJsonAtomic(cfg.configPath, raw);
  return { raw, result };
}

export function normalizeRelPath(p) {
  let norm = String(p).replace(/\\/g, "/").replace(/^\.\//, "");
  while (norm.includes("//")) norm = norm.replace("//", "/");
  return norm;
}

export function findRepoRoot(startDir) {
  const cwd = path.resolve(startDir || process.cwd());
  let cur = cwd;
  while (true) {
    if (fs.existsSync(path.join(cur, ".certify")) || fs.existsSync(path.join(cur, ".git"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return cwd;
    cur = parent;
  }
}

function escapeRegex(ch) {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const _globCache = new Map();

function globToRegex(pattern) {
  const norm = normalizeRelPath(pattern);
  const cached = _globCache.get(norm);
  if (cached) return cached;

  let out = "^";
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegex(ch);
    }
  }
  out += "$";
  const regex = new RegExp(out);
  _globCache.set(norm, regex);
  return regex;
}

export function globMatch(filePath, pattern) {
  const normPath = normalizeRelPath(filePath);
  let normPat = normalizeRelPath(pattern);
  if (normPat.endsWith("/")) normPat += "**";
  return globToRegex(normPat).test(normPath);
}

function patternSpecificity(pattern) {
  const norm = normalizeRelPath(pattern);
  const concreteParts = norm
    .split("/")
    .filter((seg) => seg && !seg.includes("*") && !seg.includes("?"));
  const stars = (norm.match(/\*/g) || []).length;
  return concreteParts.length * 100 - stars;
}

export function loadConfig(repoRootOverride, configPathOverride) {
  const repoRoot = findRepoRoot(repoRootOverride);
  const envCfg = process.env.CERTIFY_CONFIG;
  const resolvedOverride = configPathOverride || envCfg;
  const configPath = resolvedOverride
    ? path.resolve(repoRoot, resolvedOverride)
    : path.join(repoRoot, ".certify", "config.json");
  const exists = fs.existsSync(configPath) && fs.statSync(configPath).isFile();

  let raw = {};
  if (exists) {
    raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  }

  const ignorePaths = Array.isArray(raw.ignore_paths)
    ? raw.ignore_paths.map(String)
    : [...DEFAULT_IGNORE_PATHS];
  for (const builtIn of [".git/**", ".certify/**", ".cache/**"]) {
    if (!ignorePaths.includes(builtIn)) ignorePaths.push(builtIn);
  }

  const suites = (Array.isArray(raw.suites) ? raw.suites : []).map((s) => ({
    name: String(s.name),
    language: String(s.language || ""),
    source_paths: (s.source_paths || []).map(String),
    test_paths: (s.test_paths || []).map(String),
    test_command: String(s.test_command || ""),
    coverage_command: String(s.coverage_command || ""),
    coverage_artifact: String(s.coverage_artifact || ""),
    coverage_format: String(s.coverage_format || "auto"),
  }));

  const waivers = (Array.isArray(raw.waivers) ? raw.waivers : []).map((w) => ({
    id: String(w.id || ""),
    category: String(w.category || ""),
    target: String(w.target || ""),
    reason: String(w.reason || ""),
    match: String(w.match || ""),
    revisit: String(w.revisit || ""),
  }));

  const cfg = {
    repoRoot,
    configPath,
    exists,
    schema: Number(raw.schema ?? 1),
    baseBranch: String(raw.base_branch || "main"),
    ignorePaths,
    testCommand: String(raw.test_command || ""),
    coverageCommand: String(raw.coverage_command || ""),
    coverageArtifact: String(raw.coverage_artifact || ""),
    coverageFormat: String(raw.coverage_format || "auto"),
    suites,
    waivers,

    suiteByName(name) {
      return suites.find((s) => s.name === name) || null;
    },

    isIgnored(relPath) {
      const norm = normalizeRelPath(relPath);
      return ignorePaths.some((pat) => globMatch(norm, pat));
    },

    suiteFor(relPath) {
      const norm = normalizeRelPath(relPath);
      let best = null;
      let bestScore = [-Infinity, -Infinity];
      for (const suite of suites) {
        for (const pat of [...suite.test_paths, ...suite.source_paths]) {
          if (globMatch(norm, pat)) {
            const spec = patternSpecificity(pat);
            const len = pat.length;
            if (spec > bestScore[0] || (spec === bestScore[0] && len > bestScore[1])) {
              best = suite;
              bestScore = [spec, len];
            }
          }
        }
      }
      return best;
    },

    matchingWaiver(category, relPath, detail = "") {
      const norm = normalizeRelPath(relPath);
      for (const w of waivers) {
        if (w.category && w.category !== "*" && w.category !== category) continue;
        if (!w.target || !globMatch(norm, w.target)) continue;
        if (w.match && !detail.includes(w.match)) continue;
        return w;
      }
      return null;
    },
  };

  return cfg;
}
