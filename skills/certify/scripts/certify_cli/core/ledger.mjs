/**
 * Persistent finding ledger stored in .certify/ledger.json with T<n> IDs.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { normalizeRelPath, writeJsonAtomic } from "./config.mjs";
import { normalizeCategory } from "./scoring.mjs";

export function ledgerPath(cfg) {
  return path.join(cfg.repoRoot, ".certify", "ledger.json");
}

function defaultLedger() {
  return { schema: 1, next_id: 1, findings: [] };
}

export function loadLedger(cfg) {
  const p = ledgerPath(cfg);
  if (!fs.existsSync(p)) return defaultLedger();
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    return {
      schema: Number(raw.schema ?? 1),
      next_id: Number(raw.next_id ?? 1),
      findings: Array.isArray(raw.findings) ? raw.findings : [],
    };
  } catch (err) {
    throw new Error(`Failed to parse ledger at ${p}: ${err?.message || String(err)}`);
  }
}

export function saveLedger(cfg, ledger) {
  writeJsonAtomic(ledgerPath(cfg), ledger);
}

function fileHash(repoRoot, relPath) {
  const abs = path.join(repoRoot, normalizeRelPath(relPath));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  const buf = fs.readFileSync(abs);
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
}

function snapshotFiles(repoRoot, files) {
  const map = {};
  for (const f of files || []) {
    const norm = normalizeRelPath(f);
    map[norm] = fileHash(repoRoot, norm);
  }
  return map;
}

function isFindingStale(repoRoot, finding) {
  const hashes = finding.file_hashes || {};
  for (const [rel, expected] of Object.entries(hashes)) {
    const current = fileHash(repoRoot, rel);
    if (current !== expected) return true;
  }
  return false;
}

function normalizeTitleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function listFindings(cfg, { status = "open", suite = null, category = null } = {}) {
  const ledger = loadLedger(cfg);
  const out = [];
  for (const f of ledger.findings) {
    if (status && status !== "all" && f.status !== status) continue;
    if (suite && f.suite !== suite) continue;
    if (category && normalizeCategory(f.category) !== normalizeCategory(category)) continue;
    out.push({
      ...f,
      stale: f.status === "open" ? isFindingStale(cfg.repoRoot, f) : false,
    });
  }
  return out;
}

export function openSummary(cfg) {
  const open = listFindings(cfg, { status: "open" });
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  let stale = 0;
  for (const f of open) {
    const sev = String(f.severity || "P2").toUpperCase();
    if (sev in counts) counts[sev] += 1;
    if (f.stale) stale += 1;
  }
  return { total: open.length, stale, by_severity: counts };
}

export function addFindings(cfg, items, { source = "audit" } = {}) {
  const ledger = loadLedger(cfg);
  const now = new Date().toISOString();
  const added = [];
  const updated = [];

  for (const raw of items || []) {
    const files = (raw.files || []).map(normalizeRelPath).filter(Boolean).sort();
    const category = normalizeCategory(raw.category || "signal");
    const severity = String(raw.severity || "P2").toUpperCase();
    const title = String(raw.title || "").trim();
    if (!title) continue;

    const titleKey = normalizeTitleKey(title);
    const filesKey = files.join("|");

    const existing = ledger.findings.find(
      (f) =>
        f.status === "open" &&
        normalizeCategory(f.category) === category &&
        normalizeTitleKey(f.title) === titleKey &&
        (f.files || []).map(normalizeRelPath).sort().join("|") === filesKey,
    );

    if (existing) {
      existing.severity = severity;
      existing.why = raw.why ?? existing.why;
      existing.fix = raw.fix ?? existing.fix;
      existing.action = raw.action ?? existing.action;
      existing.coverage_evidence = raw.coverage_evidence ?? existing.coverage_evidence;
      existing.expected_delta = raw.expected_delta ?? existing.expected_delta;
      existing.file_hashes = snapshotFiles(cfg.repoRoot, files);
      existing.updated_at = now;
      updated.push(existing);
      continue;
    }

    const id = `T${ledger.next_id}`;
    ledger.next_id += 1;
    const entry = {
      id,
      status: "open",
      severity,
      category,
      suite: String(raw.suite || ""),
      action: String(raw.action || ""),
      files,
      title,
      why: String(raw.why || ""),
      fix: String(raw.fix || ""),
      coverage_evidence: String(raw.coverage_evidence || ""),
      expected_delta: String(raw.expected_delta || ""),
      source,
      file_hashes: snapshotFiles(cfg.repoRoot, files),
      created_at: now,
      updated_at: now,
      notes: [],
    };
    ledger.findings.push(entry);
    added.push(entry);
  }

  saveLedger(cfg, ledger);
  return { added, updated, total_open: ledger.findings.filter((f) => f.status === "open").length };
}

export function updateFinding(cfg, id, { status = null, severity = null, note = null } = {}) {
  const ledger = loadLedger(cfg);
  const target = ledger.findings.find((f) => f.id.toUpperCase() === String(id).toUpperCase());
  if (!target) return null;

  const now = new Date().toISOString();
  if (status) target.status = String(status).toLowerCase();
  if (severity) target.severity = String(severity).toUpperCase();
  if (note) {
    target.notes = Array.isArray(target.notes) ? target.notes : [];
    target.notes.push({ at: now, text: String(note) });
  }
  target.file_hashes = snapshotFiles(cfg.repoRoot, target.files);
  target.updated_at = now;

  saveLedger(cfg, ledger);
  return target;
}
