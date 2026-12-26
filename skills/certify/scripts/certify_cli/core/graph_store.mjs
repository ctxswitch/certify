/**
 * Persistence layer for .certify/graph.json (cached incremental 13-language test relationship graph).
 * Owned by cli-core to preserve the single-state-owner boundary.
 */

import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./config.mjs";

export const GRAPH_SCHEMA = 1;

export function graphPath(cfg) {
  return path.join(cfg.repoRoot, ".certify", "graph.json");
}

export function loadGraph(cfg) {
  const gp = graphPath(cfg);
  if (!fs.existsSync(gp) || !fs.statSync(gp).isFile()) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(gp, "utf8"));
    if (!raw || raw.schema !== GRAPH_SCHEMA || typeof raw.files !== "object") return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveGraph(cfg, graph) {
  const gp = graphPath(cfg);
  writeJsonAtomic(gp, {
    schema: GRAPH_SCHEMA,
    updated_at: new Date().toISOString(),
    ...graph,
  });
  return gp;
}
