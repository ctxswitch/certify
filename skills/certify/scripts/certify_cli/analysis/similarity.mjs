/**
 * Language-agnostic structural code shingling (bottom-K FNV-1a 4-grams) for
 * deterministic clone, boilerplate, and table-driven candidate detection.
 *
 * Operates on comment-stripped, string-blanked code (from lexer.mjs) so string
 * literals and comments never mask structural duplication, while preserving API
 * calls, types, fields, and keywords to prevent false positives on unrelated code.
 */

const BOTTOM_K = 48;
const SHINGLE_N = 4;

// Single-character or ultra-generic local variable names normalized away so
// parameter/local renames don't hide duplicated helper or test bodies.
const GENERIC_LOCALS = new Set([
  "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m",
  "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
  "res", "ret", "val", "tmp", "out", "err", "ctx", "req", "resp", "cfg", "opt", "opts",
]);

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Strip the leading declaration header (function/test name & parameter list) so
 * differently-named duplicates (`create_ready_run` vs `create_and_start_enactr_run`)
 * compare purely on their body structure.
 */
function stripLeadingHeader(codeText, language) {
  if (!codeText) return "";
  if (language === "python") {
    const colonIdx = codeText.indexOf(":");
    if (colonIdx >= 0 && colonIdx < 600) return codeText.slice(colonIdx + 1);
    return codeText;
  }
  if (language === "ruby") {
    const nl = codeText.indexOf("\n");
    return nl >= 0 ? codeText.slice(nl + 1) : codeText;
  }
  // Arrow functions & JS/TS test callbacks: skip parameters (including default `= {}`) to `=>`
  if (language === "typescript" || language === "javascript") {
    const arrowBlock = codeText.search(/=>\s*(?:\(\s*)?\{/);
    if (arrowBlock >= 0 && arrowBlock < 800) {
      const open = codeText.indexOf("{", arrowBlock);
      if (open >= 0) return codeText.slice(open + 1);
    }
    const arrowExpr = codeText.indexOf("=>");
    if (arrowExpr >= 0 && arrowExpr < 400) {
      return codeText.slice(arrowExpr + 2);
    }
  }
  // Brace-delimited functions/impls: skip balanced (...) parameter list before taking body `{`
  let parenDepth = 0;
  const limit = Math.min(codeText.length, 800);
  for (let i = 0; i < limit; i += 1) {
    const ch = codeText[i];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "{" && parenDepth === 0) return codeText.slice(i + 1);
  }
  return codeText;
}

/**
 * Extract parameter names from a function header and local variable binding names
 * from a body so renaming parameters/locals (e.g. `db`/`ws` vs `pool`/`org`) does
 * not mask duplicated helper or test logic, while keeping called functions, methods,
 * types, and object keys intact.
 */
function extractLocalAndParamNames(codeText, language) {
  const names = new Set();
  if (!codeText) return names;

  // 1. Parameter list inside the first balanced (...) of the header
  const openP = codeText.indexOf("(");
  if (openP >= 0 && openP < 240) {
    let depth = 0;
    let closeP = -1;
    for (let i = openP; i < Math.min(codeText.length, openP + 500); i += 1) {
      if (codeText[i] === "(") depth += 1;
      else if (codeText[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          closeP = i;
          break;
        }
      }
    }
    if (closeP > openP + 1) {
      const params = codeText.slice(openP + 1, closeP);
      for (const raw of params.split(",")) {
        const part = raw.trim();
        if (!part || part.startsWith("...")) continue;
        // Strip default value (`= ...`)
        const noDef = part.split("=")[0].trim();
        let ident = null;
        if (language === "go" || language === "java" || language === "csharp" || language === "c" || language === "cpp") {
          // `pool *DB` or `ctx context.Context` -> first ident in Go, last ident in C/Java/C#
          const toks = noDef.match(/[A-Za-z_][A-Za-z0-9_]*/g);
          if (toks && toks.length >= 1) ident = language === "go" ? toks[0] : toks[toks.length - 1];
        } else {
          // Rust/TS/JS/Python/Kotlin/Swift/PHP/Ruby: `[mut] name [: Type]`
          const m = noDef.match(/^(?:mut\s+|ref\s+|\*\*?|\$)?([A-Za-z_$][A-Za-z0-9_$]*)/);
          if (m) ident = m[1];
        }
        if (ident && ident.length >= 2 && ident !== "self" && ident !== "this") {
          names.add(ident.toLowerCase());
        }
      }
    }
  }

  // 2. Local variable declarations inside the body (`let [mut] x =`, `const x =`, `var x =`, `x :=`)
  for (const m of codeText.matchAll(/\b(?:let\s+(?:mut\s+)?|const\s+|var\s+)([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=;\n]+)?=/g)) {
    names.add(m[1].toLowerCase());
  }
  for (const m of codeText.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:=/g)) {
    names.add(m[1].toLowerCase());
  }
  return names;
}

/**
 * Tokenize comment-stripped, string-blanked code into normalized structural tokens.
 */
export function tokenizeStructural(codeText, language, { stripHeader = true } = {}) {
  const localNames = extractLocalAndParamNames(codeText, language);
  const src = stripHeader ? stripLeadingHeader(codeText, language) : String(codeText || "");
  if (!src) return [];
  const rawTokens = [];
  // Match identifiers, numeric literals, or multi-char/single-char structural operators
  const re = /[A-Za-z_$][A-Za-z0-9_$]*|\b\d+(?:\.\d+)?\b|=>|->|::|==|!=|<=|>=|&&|\|\||[{}()[\].,:;?!=<>+\-*/]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    rawTokens.push(m[0]);
  }
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (/^\d/.test(tok)) {
      tokens.push("#");
    } else if (/^[A-Za-z_$]/.test(tok)) {
      const low = tok.toLowerCase();
      const prev = rawTokens[i - 1] || "";
      const next = rawTokens[i + 1] || "";
      const isMemberOrCallOrKey = prev === "." || prev === "::" || prev === "->" || next === "(" || next === ":";
      if (!isMemberOrCallOrKey && (GENERIC_LOCALS.has(low) || localNames.has(low))) {
        tokens.push("$v");
      } else {
        tokens.push(low);
      }
    } else {
      tokens.push(tok);
    }
  }
  return tokens;
}

/**
 * Compute a compact deterministic bottom-K 4-shingle sketch plus token count.
 * Returns `{ token_count, shingle_count, shingles }` (sorted ascending uint32s).
 */
export function computeStructuralSketch(codeText, language, { stripHeader = true } = {}) {
  const tokens = tokenizeStructural(codeText, language, { stripHeader });
  const tokenCount = tokens.length;
  if (tokenCount < SHINGLE_N + 2) {
    return { token_count: tokenCount, shingle_count: 0, shingles: [] };
  }
  const unique = new Set();
  for (let i = 0; i <= tokenCount - SHINGLE_N; i += 1) {
    const gram = `${tokens[i]}\x1f${tokens[i + 1]}\x1f${tokens[i + 2]}\x1f${tokens[i + 3]}`;
    unique.add(fnv1a32(gram));
  }
  const sorted = [...unique].sort((a, b) => a - b);
  return {
    token_count: tokenCount,
    shingle_count: sorted.length,
    shingles: sorted.length > BOTTOM_K ? sorted.slice(0, BOTTOM_K) : sorted,
  };
}

/**
 * Estimate Jaccard similarity from two sorted bottom-K shingle sketches.
 * Exact when both inputs have <= BOTTOM_K unique shingles.
 */
export function sketchJaccard(a, b) {
  if (!a || !b || a.length === 0 || b.length === 0) return 0;
  let i = 0;
  let j = 0;
  let inter = 0;
  let union = 0;
  const limit = BOTTOM_K;
  while ((i < a.length || j < b.length) && union < limit) {
    if (i < a.length && (j >= b.length || a[i] < b[j])) {
      i += 1;
      union += 1;
    } else if (j < b.length && (i >= a.length || b[j] < a[i])) {
      j += 1;
      union += 1;
    } else {
      inter += 1;
      i += 1;
      j += 1;
      union += 1;
    }
  }
  return union > 0 ? inter / union : 0;
}

/**
 * Cluster items with `{ shingles, token_count, loc }` into connected components
 * whose pairwise bottom-K Jaccard similarity meets `minSimilarity` (with length-ratio
 * guard and inverted-index candidate pruning so large repos stay O(N)).
 */
export function clusterSimilarItems(
  items,
  {
    minSimilarity = 0.55,
    minTokens = 16,
    maxLengthRatio = 2.5,
    minSharedShingles = 4,
    maxPostingLen = 40,
    canPair = null,
  } = {},
) {
  const eligible = [];
  for (let idx = 0; idx < items.length; idx += 1) {
    const it = items[idx];
    if (!it || !Array.isArray(it.shingles) || it.shingles.length < minSharedShingles) continue;
    if ((it.token_count || 0) < minTokens) continue;
    eligible.push(it);
  }
  const n = eligible.length;
  if (n < 2) return [];

  // Build inverted index: shingle hash -> list of eligible indices
  const postings = new Map();
  for (let i = 0; i < n; i += 1) {
    for (const h of eligible[i].shingles) {
      let list = postings.get(h);
      if (!list) {
        list = [];
        postings.set(h, list);
      }
      list.push(i);
    }
  }

  // Count shared shingles per candidate pair
  const pairCounts = new Map();
  for (const list of postings.values()) {
    if (list.length < 2 || list.length > maxPostingLen) continue;
    for (let a = 0; a < list.length; a += 1) {
      const i = list[a];
      for (let b = a + 1; b < list.length; b += 1) {
        const j = list[b];
        const key = i * n + j;
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
    }
  }

  // Union-find over verified similar pairs
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const maxSimByRoot = new Map();
  const matchedPairs = [];

  for (const [key, shared] of pairCounts.entries()) {
    if (shared < minSharedShingles) continue;
    const i = Math.floor(key / n);
    const j = key % n;
    const A = eligible[i];
    const B = eligible[j];
    if (canPair && !canPair(A, B)) continue;
    const tMin = Math.min(A.token_count, B.token_count);
    const tMax = Math.max(A.token_count, B.token_count);
    if (tMin <= 0 || tMax / tMin > maxLengthRatio) continue;
    const sim = sketchJaccard(A.shingles, B.shingles);
    if (sim >= minSimilarity) {
      unite(i, j);
      matchedPairs.push({ i, j, sim });
    }
  }

  if (matchedPairs.length === 0) return [];

  for (const p of matchedPairs) {
    const r = find(p.i);
    const prev = maxSimByRoot.get(r) || 0;
    if (p.sim > prev) maxSimByRoot.set(r, p.sim);
  }

  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    if (!maxSimByRoot.has(r)) continue;
    let g = groups.get(r);
    if (!g) {
      g = [];
      groups.set(r, g);
    }
    g.push(eligible[i]);
  }

  const clusters = [];
  for (const [r, members] of groups.entries()) {
    if (members.length < 2) continue;
    clusters.push({
      similarity: Number((maxSimByRoot.get(r) || 0).toFixed(2)),
      members,
    });
  }
  return clusters;
}
