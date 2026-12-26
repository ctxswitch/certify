/**
 * Deterministic 1-4 monotonic severity rating across all 5 test categories.
 *
 * Scale (4 = best, 1 = worst) — worst open severity floor (min):
 *   any P0 -> 1 (critical untested security/data-integrity path, vacuous mock suite, or severe flakiness)
 *   any P1 -> 2 (material coverage gap, weak/implementation-coupled assertions, heavy-fixture duplication, or flaky test)
 *   any P2 -> 3 (localized redundant, pedantic, or dependency-only tests; test-structure/harness cleanup or minor gap)
 *   P3 / 0 -> 4 (clean or informational note only)
 *
 * Strictly monotonic: minor P3 notes can never mask a P0, and fixing findings
 * can never lower a rating.
 */

export const PROOF_CATEGORIES = ["coverage", "assertions"];
export const EFFICIENCY_CATEGORIES = ["redundancy", "signal"];
export const RELIABILITY_CATEGORIES = ["reliability"];
export const ALL_CATEGORIES = [
  ...PROOF_CATEGORIES,
  ...EFFICIENCY_CATEGORIES,
  ...RELIABILITY_CATEGORIES,
];

export const SEVERITY_RATING = {
  P0: 1,
  P1: 2,
  P2: 3,
  P3: 4,
};

const LEGACY_CATEGORY_MAP = {
  coupling: "assertions",
  contracts: "assertions",
  duplication: "redundancy",
  waste: "signal",
  noise: "signal",
  isolation: "reliability",
  determinism: "reliability",
  flakiness: "reliability",
};

export function normalizeCategory(raw) {
  const key = String(raw || "signal").toLowerCase();
  return LEGACY_CATEGORY_MAP[key] || key;
}

export function worstSeverityRating(severities) {
  if (!severities || severities.length === 0) return 4;
  let worst = 4;
  for (const s of severities) {
    const val = SEVERITY_RATING[String(s || "P2").toUpperCase()] ?? 3;
    if (val < worst) worst = val;
  }
  return worst;
}

// Retained as alias for backward compatibility with callers/tests importing medianRating
export const medianRating = worstSeverityRating;

export function computeScore(findings) {
  const countsByCategory = {};
  const severitiesByCategory = {};
  for (const cat of ALL_CATEGORIES) {
    countsByCategory[cat] = { P0: 0, P1: 0, P2: 0, P3: 0 };
    severitiesByCategory[cat] = [];
  }

  const totalsBySeverity = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const allSeverities = [];

  for (const f of findings || []) {
    if (f.status && f.status !== "open") continue;
    const norm = normalizeCategory(f.category);
    const cat = norm in countsByCategory ? norm : "signal";

    const rawSev = String(f.severity || "P2").toUpperCase();
    const sev = rawSev in SEVERITY_RATING ? rawSev : "P2";

    countsByCategory[cat][sev] += 1;
    severitiesByCategory[cat].push(sev);
    totalsBySeverity[sev] += 1;
    allSeverities.push(sev);
  }

  const categories = {};
  for (const cat of ALL_CATEGORIES) {
    categories[cat] = {
      rating: worstSeverityRating(severitiesByCategory[cat]),
      max: 4,
      counts: countsByCategory[cat],
    };
  }

  return {
    rating: worstSeverityRating(allSeverities),
    max: 4,
    totals_by_severity: totalsBySeverity,
    categories,
  };
}
