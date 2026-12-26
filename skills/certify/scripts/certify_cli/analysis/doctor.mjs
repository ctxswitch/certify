/**
 * Deterministic health check for .certify/config.json, .certify/ledger.json, and stale run caches.
 */

import fs from "node:fs";
import path from "node:path";
import { globMatch } from "../core/config.mjs";
import { graphPath } from "../core/graph_store.mjs";
import { listFindings } from "../core/ledger.mjs";
import { walkRepoFiles } from "./files.mjs";

export function runDoctor(cfg) {
  const issues = [];
  const allFiles = walkRepoFiles(cfg);

  if (!cfg.exists) {
    issues.push({
      severity: "P0",
      kind: "missing_config",
      detail: "Missing .certify/config.json. Run /certify init to configure test suites and coverage commands.",
    });
    return { healthy: false, issues, summary: { suites: 0, waivers: 0, open_findings: 0, files_scanned: allFiles.length } };
  }

  if (!cfg.testCommand && cfg.suites.every((s) => !s.test_command)) {
    issues.push({
      severity: "P1",
      kind: "missing_test_command",
      detail: "No canonical test_command configured in .certify/config.json.",
    });
  }

  if (!cfg.coverageCommand && cfg.suites.every((s) => !s.coverage_command)) {
    issues.push({
      severity: "P2",
      kind: "missing_coverage_command",
      detail: "No coverage_command configured; audits will lack measured coverage baselines until configured.",
    });
  }

  for (const suite of cfg.suites) {
    for (const pat of suite.test_paths) {
      if (!allFiles.some((f) => globMatch(f, pat))) {
        issues.push({
          severity: "P2",
          kind: "dead_glob",
          suite: suite.name,
          detail: `Suite "${suite.name}" test_paths glob "${pat}" matches 0 files.`,
        });
      }
    }
    for (const pat of suite.source_paths) {
      if (!allFiles.some((f) => globMatch(f, pat))) {
        issues.push({
          severity: "P2",
          kind: "dead_glob",
          suite: suite.name,
          detail: `Suite "${suite.name}" source_paths glob "${pat}" matches 0 files.`,
        });
      }
    }
  }

  for (const w of cfg.waivers) {
    if (!w.target || !allFiles.some((f) => globMatch(f, w.target))) {
      issues.push({
        severity: "P2",
        kind: "unused_waiver",
        detail: `Waiver "${w.id || w.target}" matches 0 files.`,
      });
    }
    if (!w.reason) {
      issues.push({
        severity: "P2",
        kind: "waiver_missing_reason",
        detail: `Waiver "${w.id || w.target}" has no recorded reason.`,
      });
    }
  }

  let openFindings = [];
  try {
    openFindings = listFindings(cfg, { status: "open" });
  } catch (err) {
    issues.push({
      severity: "P0",
      kind: "ledger_corrupt",
      detail: err?.message || "Failed to read .certify/ledger.json.",
    });
  }

  for (const f of openFindings) {
    const missingFiles = (f.files || []).filter(
      (rel) => !fs.existsSync(path.join(cfg.repoRoot, rel)),
    );
    if (missingFiles.length > 0) {
      issues.push({
        severity: "P2",
        kind: "orphaned_finding",
        finding_id: f.id,
        detail: `Open finding ${f.id} references deleted file(s): ${missingFiles.join(", ")}.`,
      });
    } else if (f.stale) {
      issues.push({
        severity: "P3",
        kind: "stale_finding",
        finding_id: f.id,
        detail: `Open finding ${f.id} is stale (referenced files changed since last check).`,
      });
    }
  }

  if (!fs.existsSync(graphPath(cfg))) {
    issues.push({
      severity: "P3",
      kind: "missing_graph",
      detail: "No .certify/graph.json cache found. Run /certify sync to build the test relationship graph.",
    });
  }

  const cacheDir = path.join(cfg.repoRoot, ".cache", "certify");
  if (fs.existsSync(cacheDir) && fs.statSync(cacheDir).isDirectory()) {
    const leftover = fs.readdirSync(cacheDir).filter((e) => !e.startsWith("."));
    if (leftover.length > 0) {
      issues.push({
        severity: "P3",
        kind: "leftover_run_cache",
        detail: `Incomplete run cache(s) found in .cache/certify/: ${leftover.join(", ")}. Resume or clean up.`,
      });
    }
  }

  const blocking = issues.filter((i) => i.severity === "P0" || i.severity === "P1" || i.severity === "P2");
  return {
    healthy: blocking.length === 0,
    issues,
    summary: {
      suites: cfg.suites.length,
      waivers: cfg.waivers.length,
      open_findings: openFindings.length,
      files_scanned: allFiles.length,
    },
  };
}
