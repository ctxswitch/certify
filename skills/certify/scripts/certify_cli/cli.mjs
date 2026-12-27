/**
 * Thin CLI entrypoint for certify: context, discover, footprint, compare, diff, score, ledger, doctor.
 */

import fs from "node:fs";
import path from "node:path";
import { globMatch, loadConfig, normalizeRelPath } from "./core/config.mjs";
import { annotateSignal } from "./core/graph_store.mjs";
import { addFindings, listFindings, openSummary, updateFinding } from "./core/ledger.mjs";
import { computeScore } from "./core/scoring.mjs";
import { collectGitDiff, gitChangedFiles, isTestFilePath, isTestHelperPath, SKIP_DIRS } from "./analysis/files.mjs";
import { measureFootprint } from "./analysis/footprint.mjs";
import { discoverRepo } from "./analysis/discover.mjs";
import { runDoctor } from "./analysis/doctor.mjs";
import { parseCoverageFile } from "./coverage/parsers.mjs";
import { compareCoverage, filterCoverageReport, summarizeCoverage, uncoveredClusters } from "./coverage/compare.mjs";

const BOOLEAN_FLAGS = new Set(["json", "diff", "all", "help", "include-annotated", "save-graph", "has-coverage"]);

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith("--")) {
      const body = tok.slice(2);
      const eq = body.indexOf("=");
      if (eq !== -1) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[body] = next;
          i += 1;
        } else {
          flags[body] = true;
        }
      }
    } else {
      positionals.push(tok);
    }
  }
  return { flags, positionals };
}

function resolveGlobArtifact(cfg, pattern) {
  const matches = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = normalizeRelPath(path.relative(cfg.repoRoot, abs));
      if (entry.isDirectory()) {
        if (!cfg.isIgnored(`${rel}/`)) walk(abs);
      } else if (entry.isFile() && globMatch(rel, pattern)) {
        matches.push({ abs, mtimeMs: fs.statSync(abs).mtimeMs });
      }
    }
  }
  walk(cfg.repoRoot);
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.abs || null;
}

function resolveCoveragePath(cfg, explicitPath) {
  if (explicitPath) {
    if (path.isAbsolute(explicitPath)) return explicitPath;
    const inRoot = path.resolve(cfg.repoRoot, explicitPath);
    return fs.existsSync(inRoot) ? inRoot : path.resolve(explicitPath);
  }
  if (!cfg.coverageArtifact) return null;
  if (cfg.coverageArtifact.includes("*") || cfg.coverageArtifact.includes("?")) {
    const resolved = resolveGlobArtifact(cfg, cfg.coverageArtifact);
    if (!resolved) throw new Error(`No coverage artifact matching glob "${cfg.coverageArtifact}" in ${cfg.repoRoot}`);
    return resolved;
  }
  return path.resolve(cfg.repoRoot, cfg.coverageArtifact);
}

function outJson(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function cmdContext(cfg, flags) {
  const open = openSummary(cfg);
  const changed = gitChangedFiles(cfg.repoRoot, cfg.baseBranch).filter((f) => !cfg.isIgnored(f));
  const payload = {
    repo_root: cfg.repoRoot,
    config_exists: cfg.exists,
    base_branch: cfg.baseBranch,
    test_command: cfg.testCommand || null,
    coverage_command: cfg.coverageCommand || null,
    coverage_artifact: cfg.coverageArtifact || null,
    suites: cfg.suites.map((s) => s.name),
    waivers: cfg.waivers.length,
    open_findings: open,
    changed_files_count: changed.length,
  };
  if (flags.json) return outJson(payload);

  const lines = [
    `Certify context (${cfg.repoRoot})`,
    `  Config:   ${cfg.exists ? ".certify/config.json loaded" : "not initialized (run /certify init)"}`,
    `  Commands: test=${cfg.testCommand || "unset"} | coverage=${cfg.coverageCommand || "unset"}`,
    `  Suites:   ${cfg.suites.length > 0 ? cfg.suites.map((s) => s.name).join(", ") : "default"} (${cfg.waivers.length} waivers)`,
    `  Ledger:   ${open.total} open (${open.by_severity.P0} P0, ${open.by_severity.P1} P1, ${open.by_severity.P2} P2, ${open.by_severity.P3} P3${open.stale ? `, ${open.stale} stale` : ""})`,
    `  Diff:     ${changed.length} changed file(s) vs ${cfg.baseBranch}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function cmdDiscover(cfg, flags) {
  const res = discoverRepo(cfg);
  if (flags.json) return outJson(res);
  process.stdout.write(
    `Languages: ${res.languages.join(", ") || "none"}\n` +
      `Footprint: ${res.footprint.test_file_count} test files, ${res.footprint.inline_test_file_count} inline-test files, ${res.footprint.test_cases} cases, ${res.footprint.test_loc} test LOC\n` +
      `Test cmd:  ${res.suggested_defaults.test_command || "not detected"}\n` +
      `Cov cmd:   ${res.suggested_defaults.coverage_command || "not detected"}\n`,
  );
}

function cmdFootprint(cfg, positionals, flags) {
  let coverage = null;
  if (typeof flags.coverage === "string" && flags.coverage.trim()) {
    const covPath = resolveCoveragePath(cfg, flags.coverage);
    if (!covPath) throw new Error(`Coverage artifact not found: ${flags.coverage}`);
    const format = typeof flags.format === "string" ? flags.format : cfg.coverageFormat || "auto";
    coverage = filterCoverageReport(parseCoverageFile(covPath, { format, repoRoot: cfg.repoRoot }), (f) =>
      isProductionCoverageFile(cfg, f),
    );
  }
  const res = measureFootprint(cfg, {
    targets: positionals,
    useDiff: Boolean(flags.diff),
    scanAll: Boolean(flags.all) || positionals.length === 0,
    baseBranch: typeof flags.base === "string" ? flags.base : null,
    saveGraph: Boolean(flags["save-graph"]),
    includeAnnotated: Boolean(flags["include-annotated"]),
    hasCoverage: Boolean(flags["has-coverage"]) || Boolean(coverage),
    coverage,
  });
  if (flags.json) return outJson(res);
  const g = res.test_graph;
  const annNote = g && g.summary.annotated_benign > 0 ? ` (${g.summary.annotated_benign} annotated benign hidden)` : "";
  const reachNote = g?.coverage_overlay
    ? `${g.leads.reachability.uncovered_prod_files.length} uncovered files, ${g.leads.reachability.uncovered_prod_symbols.length} uncovered symbols (runtime ${g.coverage_overlay.line_pct ?? "n/a"}%)`
    : `${g?.leads.reachability.untested_prod_files.length ?? 0} untested files, ${g?.leads.reachability.uncalled_prod_symbols.length ?? 0} uncalled symbols`;
  const graphLine = g
    ? `Graph (v${g.schema}): ${g.summary.edges.total} edges${annNote} | verification: ${g.leads.verification.zero_verification_tests.length} zero-assert, ${g.leads.verification.interaction_heavy_tests.length} interaction-heavy, ${g.leads.verification.sparse_verification_outliers.length} sparse | isolation/doubles: ${g.leads.isolation_and_doubles.duplicate_interface_doubles.length} dup-iface, ${g.leads.isolation_and_doubles.repeated_module_doubles.length} repeated-mod, ${g.leads.isolation_and_doubles.unreached_doubles.length} unreached-double, ${g.leads.isolation_and_doubles.unreset_shared_state.length} unreset-state, ${g.leads.isolation_and_doubles.unpaired_env_mutations.length} unpaired-env, ${g.leads.isolation_and_doubles.resource_exposures.length} resource | fixtures/duplication: ${g.leads.fixtures_and_scope.redeclared_fixtures.length} redecl-fixture, ${g.leads.fixtures_and_scope.similar_fixtures.length} similar-fixture, ${g.leads.fixtures_and_scope.near_duplicate_tests.length} dup-test, ${g.leads.fixtures_and_scope.overlapping_prod_targets.length} prod-overlap, ${g.leads.fixtures_and_scope.logic_fixture_outliers.length} logic-fixture, ${g.leads.fixtures_and_scope.scope_outliers.length} scope, ${g.leads.fixtures_and_scope.table_driven_candidates.length} table-driven | reachability: ${reachNote}\n`
    : "";
  process.stdout.write(
    `Scope: ${res.scope}\n` +
      `Test files: ${res.test_file_count} (+${res.inline_test_file_count} inline, ${res.existing_scaffolding.length} shared helper(s)) | Cases: ${res.test_cases} | Test LOC: ${res.test_loc} | Prod LOC: ${res.prod_loc}\n` +
      graphLine,
  );
}

function isProductionCoverageFile(cfg, relFile) {
  return !cfg.isIgnored(relFile) && !isTestFilePath(relFile, cfg) && !isTestHelperPath(relFile, cfg);
}

function cmdCoverage(cfg, positionals, flags) {
  const sub = positionals[0];
  const format = typeof flags.format === "string" ? flags.format : cfg.coverageFormat || "auto";
  const filterFile = (f) => isProductionCoverageFile(cfg, f);

  if (sub === "summary") {
    const file = resolveCoveragePath(cfg, positionals[1]);
    if (!file) throw new Error("Usage: certify coverage summary <coverage-file> [--format <fmt>] [--json]");
    const parsed = filterCoverageReport(parseCoverageFile(file, { format, repoRoot: cfg.repoRoot }), filterFile);
    const summary = summarizeCoverage(parsed);
    const gaps = uncoveredClusters(parsed);
    const payload = { summary, uncovered_clusters: gaps };
    if (flags.json) return outJson(payload);
    process.stdout.write(
      `Format: ${summary.format} | Files: ${summary.files_measured} | Lines: ${summary.lines.hit}/${summary.lines.found} (${summary.lines.pct ?? "n/a"}%)\n`,
    );
    return;
  }

  if (sub === "compare") {
    const baseFile = positionals[1];
    const currFile = positionals[2];
    if (!baseFile || !currFile) {
      throw new Error("Usage: certify coverage compare <baseline-file> <current-file> [--format <fmt>] [--json]");
    }
    const baseParsed = parseCoverageFile(baseFile, { format, repoRoot: cfg.repoRoot });
    const currParsed = parseCoverageFile(currFile, { format, repoRoot: cfg.repoRoot });
    const diff = compareCoverage(baseParsed, currParsed, { filterFile });
    if (flags.json) {
      outJson(diff);
    } else {
      process.stdout.write(
        `${diff.regressed ? "REGRESSED" : "OK"}: ${diff.regressions.length} regression(s), ${diff.gains.length} gain(s)\n`,
      );
      for (const r of diff.regressions) {
        process.stdout.write(
          `  - ${r.file} (${r.metric}): ${r.baseline} -> ${r.current}${r.lost_ranges?.length ? ` [lost lines: ${r.lost_ranges.join(", ")}]` : ""}\n`,
        );
      }
    }
    if (diff.regressed) process.exitCode = 2;
    return;
  }

  throw new Error("Usage: certify coverage <summary|compare> ...");
}

function cmdDiff(cfg, flags) {
  const base = typeof flags.base === "string" ? flags.base : cfg.baseBranch;
  const res = collectGitDiff(cfg, base);
  if (typeof flags.out === "string") {
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, res.diff, "utf8");
    const meta = {
      base_branch: res.base_branch,
      out: flags.out,
      changed_files: res.changed_files,
      untracked_files: res.untracked_files,
      prod_files_changed: res.prod_files_changed,
      test_files_changed: res.test_files_changed,
      test_helper_files_changed: res.test_helper_files_changed,
      bytes: Buffer.byteLength(res.diff, "utf8"),
    };
    if (flags.json) return outJson(meta);
    process.stdout.write(`Wrote diff (${meta.bytes} bytes) to ${flags.out}\n`);
    return;
  }
  if (flags.json) return outJson(res);
  process.stdout.write(res.diff);
}

function cmdScore(positionals, flags) {
  const file = positionals[0];
  if (!file) throw new Error("Usage: certify score <findings.json> [--json]");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const items = Array.isArray(raw) ? raw : raw.findings || [];
  const res = computeScore(items);
  if (flags.json) return outJson(res);
  process.stdout.write(
    `Rating: ${res.rating}/4 | ${res.totals_by_severity.P0} P0, ${res.totals_by_severity.P1} P1, ${res.totals_by_severity.P2} P2, ${res.totals_by_severity.P3} P3\n`,
  );
}

function cmdLedger(cfg, positionals, flags) {
  const sub = positionals[0];
  if (sub === "list") {
    const items = listFindings(cfg, {
      status: typeof flags.status === "string" ? flags.status : "open",
      suite: typeof flags.suite === "string" ? flags.suite : null,
      category: typeof flags.category === "string" ? flags.category : null,
    });
    if (flags.json) return outJson({ findings: items });
    for (const f of items) {
      process.stdout.write(`${f.id} [${f.severity}] ${f.category}: ${f.title}${f.stale ? " (stale)" : ""}\n`);
    }
    return;
  }
  if (sub === "add") {
    const file = positionals[1] || (typeof flags.file === "string" ? flags.file : null);
    if (!file) throw new Error("Usage: certify ledger add <findings.json> [--source audit|diff] [--json]");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const items = Array.isArray(raw) ? raw : raw.findings || [];
    const res = addFindings(cfg, items, { source: typeof flags.source === "string" ? flags.source : "audit" });
    const dismissed = !Array.isArray(raw) && Array.isArray(raw.dismissed_signals) ? raw.dismissed_signals : [];
    const annotated = [];
    for (const d of dismissed) {
      if (!d || typeof d !== "object") continue;
      const key = d.signal_key || d.key;
      if (!key) continue;
      annotated.push(
        annotateSignal(cfg, {
          key,
          files: Array.isArray(d.files) ? d.files : d.file ? [d.file] : [],
          verdict: d.verdict || "benign",
          note: d.note || d.reason || "",
        }),
      );
    }
    if (annotated.length > 0) res.annotated_signals = annotated;
    if (flags.json) return outJson(res);
    const annText = annotated.length > 0 ? `, annotated=${annotated.length}` : "";
    process.stdout.write(`Added ${res.added.length}, updated ${res.updated.length}, open=${res.total_open}${annText}\n`);
    return;
  }
  if (sub === "update") {
    const id = positionals[1];
    if (!id) throw new Error("Usage: certify ledger update <ID> [--status fixed|waived|open] [--note <text>]");
    const updated = updateFinding(cfg, id, {
      status: typeof flags.status === "string" ? flags.status : null,
      severity: typeof flags.severity === "string" ? flags.severity : null,
      note: typeof flags.note === "string" ? flags.note : null,
    });
    if (!updated) throw new Error(`Finding ${id} not found`);
    if (flags.json) return outJson(updated);
    process.stdout.write(`Updated ${updated.id} -> ${updated.status}\n`);
    return;
  }
  throw new Error("Usage: certify ledger <list|add|update> ...");
}

function cmdDoctor(cfg, flags) {
  const res = runDoctor(cfg);
  if (flags.json) return outJson(res);
  if (res.healthy) {
    process.stdout.write(
      `Healthy: ${res.summary.suites} suites · ${res.summary.waivers} waivers · ${res.summary.open_findings} open findings · ${res.summary.files_scanned} files scanned.\n`,
    );
  } else {
    process.stdout.write(`Found ${res.issues.length} issue(s):\n`);
    for (const i of res.issues) process.stdout.write(`  [${i.severity}] ${i.kind}: ${i.detail}\n`);
  }
  if (!res.healthy) process.exitCode = 1;
}

export async function main(argv = process.argv.slice(2)) {
  const { flags, positionals } = parseArgs(argv);
  const cmd = positionals[0];
  const rest = positionals.slice(1);
  const repoRoot = typeof flags.root === "string" ? flags.root : null;
  const configOverride = typeof flags.config === "string" ? flags.config : null;
  const cfg = loadConfig(repoRoot, configOverride);

  if (!cmd || cmd === "help" || flags.help) {
    process.stdout.write(
      "Usage: certify <context|discover|footprint|coverage|diff|score|ledger|doctor> [options]\n",
    );
    return;
  }

  switch (cmd) {
    case "context":
      return cmdContext(cfg, flags);
    case "discover":
      return cmdDiscover(cfg, flags);
    case "footprint":
      return cmdFootprint(cfg, rest, flags);
    case "coverage":
      return cmdCoverage(cfg, rest, flags);
    case "diff":
      return cmdDiff(cfg, flags);
    case "score":
      return cmdScore(rest, flags);
    case "ledger":
      return cmdLedger(cfg, rest, flags);
    case "doctor":
      return cmdDoctor(cfg, flags);
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}
