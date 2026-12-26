import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../../skills/certify/scripts/certify_cli/core/config.mjs";
import { addFindings, listFindings, loadLedger, updateFinding } from "../../skills/certify/scripts/certify_cli/core/ledger.mjs";
import { ALL_CATEGORIES, computeScore, medianRating } from "../../skills/certify/scripts/certify_cli/core/scoring.mjs";
import { collectTargetFiles, isTestFilePath } from "../../skills/certify/scripts/certify_cli/analysis/files.mjs";
import { measureFootprint } from "../../skills/certify/scripts/certify_cli/analysis/footprint.mjs";
import { discoverRepo } from "../../skills/certify/scripts/certify_cli/analysis/discover.mjs";
import { runDoctor } from "../../skills/certify/scripts/certify_cli/analysis/doctor.mjs";
import { parseCoverageFile } from "../../skills/certify/scripts/certify_cli/coverage/parsers.mjs";
import { compareCoverage, uncoveredClusters } from "../../skills/certify/scripts/certify_cli/coverage/compare.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../../skills/certify/scripts/certify");

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "certify-test-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

test("measures test footprint, inline tests, and reliability signals across all 13 languages", () => {
  withTempRepo((dir) => {
    writeFile(
      dir,
      "src/lib.rs",
      `pub fn add(a: i32, b: i32) -> i32 { a + b }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn adds() { std::thread::sleep(std::time::Duration::from_millis(5)); }\n  #[tokio::test]\n  async fn async_case() {}\n}\n`,
    );
    writeFile(dir, "src/app.test.ts", `test("a", () => { setTimeout(() => {}, 10); });\nit("b", () => { Date.now(); });\n`);
    writeFile(dir, "pkg/math_test.go", `package pkg\nfunc TestAdd(t *testing.T) { t.Run("sub", func(t *testing.T) {}) }\n`);
    writeFile(dir, "tests/test_auth.py", `def test_login():\n  pass\nasync def test_logout():\n  pass\n`);
    writeFile(dir, "src/test/java/AppTest.java", `class AppTest { @Test void one() {} @ParameterizedTest void two() {} }\n`);
    writeFile(dir, "src/test/kotlin/AppSpec.kt", `class AppSpec { @Test fun checks() {} }\n`);
    writeFile(dir, "MyApp.Tests/AuthTests.cs", `class AuthTests { [Fact] void Ok() {} [Theory] void Cases() {} }\n`);
    writeFile(dir, "tests/parser_test.c", `TEST(Parser, Parses) {}\n`);
    writeFile(dir, "tests/engine_test.cpp", `TEST_CASE("runs") {}\nSCENARIO("handles") {}\n`);
    writeFile(dir, "spec/user_spec.rb", `it "creates user" do\nend\n`);
    writeFile(dir, "tests/OrderTest.php", `class OrderTest { public function testTotal() {} }\n`);
    writeFile(dir, "Tests/CoreTests/CoreTests.swift", `final class CoreTests { func testDecode() {} }\n`);
    writeFile(dir, "src/calc.zig", `pub fn mul(a: i32, b: i32) i32 { return a * b; }\ntest "multiplies" {\n  const x = mul(2, 3);\n  _ = x;\n}\n`);

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });

    assert.equal(fp.test_file_count, 11);
    assert.equal(fp.inline_test_file_count, 2); // Rust + Zig inline tests
    assert.equal(fp.test_cases, 18);
    assert.equal(Object.keys(fp.by_language).length, 13);
    assert.equal(fp.reliability_signals.length, 2); // Rust sleep + TS setTimeout/Date.now
  });
});

test("discovers manifests and suggested test/coverage commands across ecosystems", () => {
  withTempRepo((dir) => {
    writeFile(dir, "Cargo.toml", `[package]\nname = "demo"\n`);
    writeFile(dir, "go.mod", `module example.com/demo\n`);
    writeFile(dir, "pyproject.toml", `[project]\nname = "demo"\n`);
    writeFile(dir, "build.zig", `const std = @import("std");\n`);
    writeFile(dir, "src/main.rs", `fn main() {}\n`);

    const cfg = loadConfig(dir);
    const res = discoverRepo(cfg);
    const langs = res.detected_tooling.map((t) => t.language);

    assert.deepEqual(langs, ["rust", "go", "python", "zig"]);
    assert.equal(res.suggested_defaults.test_command, "cargo test --workspace");
    assert.match(res.suggested_defaults.coverage_command, /cargo llvm-cov/);
  });
});

test("parses all 5 coverage formats and enforces strict per-file non-regression without averaging", () => {
  withTempRepo((dir) => {
    // 1. LCOV: File A drops 1 line while File B gains 5 lines -> MUST regress (no averaging!)
    const baseLcov = writeFile(
      dir,
      "base.lcov",
      [
        "SF:src/auth.js",
        "DA:1,1",
        "DA:2,1",
        "DA:3,0",
        "BRF:2",
        "BRH:2",
        "FNF:1",
        "FNH:1",
        "end_of_record",
        "SF:src/util.js",
        "DA:1,1",
        "DA:2,0",
        "DA:3,0",
        "end_of_record",
      ].join("\n"),
    );
    const regressedLcov = writeFile(
      dir,
      "regressed.lcov",
      [
        "SF:src/auth.js",
        "DA:1,1",
        "DA:2,0",
        "DA:3,1",
        "BRF:2",
        "BRH:1",
        "FNF:1",
        "FNH:1",
        "end_of_record",
        "SF:src/util.js",
        "DA:1,1",
        "DA:2,1",
        "DA:3,1",
        "end_of_record",
      ].join("\n"),
    );

    const baseParsed = parseCoverageFile(baseLcov, { repoRoot: dir });
    const regParsed = parseCoverageFile(regressedLcov, { repoRoot: dir });
    const diff = compareCoverage(baseParsed, regParsed);

    assert.equal(diff.regressed, true);
    assert.equal(diff.regressions.some((r) => r.file === "src/auth.js" && r.metric === "lines" && r.lost_lines.includes(2)), true);
    assert.equal(diff.regressions.some((r) => r.file === "src/auth.js" && r.metric === "branches"), true);
    assert.equal(diff.gains.some((g) => g.file === "src/util.js" && g.gained_ranges.includes("2-3")), true);

    const clusters = uncoveredClusters(baseParsed);
    assert.equal(clusters[0].file, "src/util.js");
    assert.deepEqual(clusters[0].uncovered_ranges, ["2-3"]);

    // 2. Go coverprofile
    const goCov = writeFile(dir, "cover.out", "mode: count\nexample/a.go:10.1,12.2 2 1\nexample/a.go:14.1,15.2 1 0\n");
    const parsedGo = parseCoverageFile(goCov);
    assert.equal(parsedGo.format, "gocover");
    assert.equal(parsedGo.files["example/a.go"].lines_hit, 3);
    assert.equal(parsedGo.files["example/a.go"].lines_found, 5);

    // 3. Cobertura XML
    const xmlCov = writeFile(
      dir,
      "cov.xml",
      `<coverage><packages><package><classes><class filename="app/billing.py"><lines><line number="1" hits="2" condition-coverage="50% (1/2)"/><line number="2" hits="0"/></lines></class></classes></package></packages></coverage>`,
    );
    const parsedXml = parseCoverageFile(xmlCov);
    assert.equal(parsedXml.format, "cobertura");
    assert.equal(parsedXml.files["app/billing.py"].lines_hit, 1);
    assert.equal(parsedXml.files["app/billing.py"].branches_hit, 1);
    assert.equal(parsedXml.files["app/billing.py"].branches_found, 2);

    // 4. Istanbul coverage-final.json
    const istanbulCov = writeFile(
      dir,
      "coverage-final.json",
      JSON.stringify({
        "src/api.ts": {
          path: "src/api.ts",
          statementMap: { "0": { start: { line: 4 } }, "1": { start: { line: 5 } } },
          s: { "0": 1, "1": 0 },
          f: { "0": 1 },
          b: { "0": [1, 0] },
        },
      }),
    );
    const parsedIst = parseCoverageFile(istanbulCov);
    assert.equal(parsedIst.format, "istanbul-final");
    assert.equal(parsedIst.files["src/api.ts"].lines_hit, 1);
    assert.equal(parsedIst.files["src/api.ts"].branches_hit, 1);

    // 5. LLVM-cov JSON
    const llvmCov = writeFile(
      dir,
      "llvm.json",
      JSON.stringify({
        data: [
          {
            files: [
              {
                filename: `${dir}/crates/core/lib.rs`,
                summary: { lines: { count: 4, covered: 3 }, branches: { count: 2, covered: 1 }, functions: { count: 1, covered: 1 } },
                segments: [
                  [10, 1, 2, true, true],
                  [11, 1, 0, true, false],
                ],
              },
            ],
          },
        ],
      }),
    );
    const parsedLlvm = parseCoverageFile(llvmCov, { repoRoot: dir });
    assert.equal(parsedLlvm.format, "llvm-cov-json");
    assert.equal(parsedLlvm.files["crates/core/lib.rs"].lines_hit, 3);
    assert.equal(parsedLlvm.files["crates/core/lib.rs"].lines[11], 0);
  });
});

test("computes 1-4 median ratings conservatively across all 5 categories", () => {
  assert.deepEqual(ALL_CATEGORIES, ["coverage", "assertions", "redundancy", "signal", "reliability"]);
  assert.equal(medianRating([]), 4);
  assert.equal(medianRating(["P0", "P1"]), 1); // floor((1+2)/2) = 1
  assert.equal(medianRating(["P1", "P2"]), 2); // floor((2+3)/2) = 2
  assert.equal(medianRating(["P2", "P3"]), 3); // floor((3+4)/2) = 3

  const score = computeScore([
    { category: "coverage", severity: "P0", status: "open" },
    { category: "coupling", severity: "P1", status: "open" }, // legacy alias -> assertions
    { category: "signal", severity: "P2", status: "fixed" }, // ignored when fixed
  ]);
  assert.equal(score.rating, 1);
  assert.equal(score.categories.coverage.rating, 1);
  assert.equal(score.categories.assertions.rating, 2);
  assert.equal(score.categories.signal.rating, 4);
});

test("tracks ledger lifecycle, deduplication, staleness, doctor checks, and CLI exit codes", () => {
  withTempRepo((dir) => {
    writeFile(dir, "src/auth.js", "export const ok = true;\n");
    writeFile(dir, "tests/auth.test.js", 'test("ok", () => {});\n');
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        base_branch: "main",
        test_command: "node --test",
        coverage_command: "node --test --experimental-test-coverage",
        suites: [{ name: "unit", language: "javascript", source_paths: ["src/**"], test_paths: ["tests/**"] }],
        waivers: [{ id: "W1", category: "signal", target: "tests/deleted.test.js", reason: "dead" }],
      }),
    );

    const cfg = loadConfig(dir);
    const added = addFindings(cfg, [
      { category: "signal", severity: "P2", files: ["tests/auth.test.js"], title: "Zero-assertion smoke test" },
    ]);
    assert.equal(added.added.length, 1);
    assert.equal(added.added[0].id, "T1");

    // Duplicate open finding updates in place rather than creating T2
    const dup = addFindings(cfg, [
      { category: "signal", severity: "P1", files: ["tests/auth.test.js"], title: "Zero-assertion smoke test" },
    ]);
    assert.equal(dup.added.length, 0);
    assert.equal(dup.updated.length, 1);

    // Modifying referenced test file marks finding stale
    writeFile(dir, "tests/auth.test.js", 'test("ok", () => { assert(true); });\n');
    const open = listFindings(cfg, { status: "open" });
    assert.equal(open[0].stale, true);

    // Doctor flags unused waiver and stale finding
    const doc = runDoctor(cfg);
    assert.equal(doc.healthy, false);
    assert.equal(doc.issues.some((i) => i.kind === "unused_waiver"), true);
    assert.equal(doc.issues.some((i) => i.kind === "stale_finding"), true);

    // Update finding to fixed
    const updated = updateFinding(cfg, "T1", { status: "fixed", note: "Added assertion" });
    assert.equal(updated.status, "fixed");

    // CLI binary contract: context exits 0; coverage compare exits 2 on regression
    const ctxOut = execFileSync(CLI_BIN, ["context", "--root", dir, "--json"], { encoding: "utf8" });
    const ctxJson = JSON.parse(ctxOut);
    assert.equal(ctxJson.config_exists, true);
    assert.equal(ctxJson.open_findings.total, 0);

    const b = writeFile(dir, "b.lcov", "SF:src/auth.js\nDA:1,1\nend_of_record\n");
    const c = writeFile(dir, "c.lcov", "SF:src/auth.js\nDA:1,0\nend_of_record\n");
    const cmp = spawnSync(CLI_BIN, ["coverage", "compare", b, c, "--root", dir], { encoding: "utf8" });
    assert.equal(cmp.status, 2);
    assert.match(cmp.stdout, /REGRESSED/);
  });
});

test("parses JaCoCo, Clover, and Cobertura-with-methods XML accurately and rejects empty reports", () => {
  withTempRepo((dir) => {
    // JaCoCo XML
    const jacoco = writeFile(
      dir,
      "jacoco.xml",
      `<report name="app"><package name="com/example"><sourcefile name="Auth.java"><line nr="10" mi="0" ci="3" mb="1" cb="1"/><line nr="11" mi="2" ci="0" mb="0" cb="0"/></sourcefile></package></report>`,
    );
    const parsedJ = parseCoverageFile(jacoco);
    assert.equal(parsedJ.format, "jacoco");
    assert.equal(parsedJ.files["com/example/Auth.java"].lines_hit, 1);
    assert.equal(parsedJ.files["com/example/Auth.java"].lines_found, 2);
    assert.equal(parsedJ.files["com/example/Auth.java"].branches_hit, 1);
    assert.equal(parsedJ.files["com/example/Auth.java"].branches_found, 2);

    // Clover XML
    const clover = writeFile(
      dir,
      "clover.xml",
      `<coverage generated="1"><project><file name="src/Order.php"><line num="5" type="stmt" count="2"/><line num="6" type="stmt" count="0"/></file></project></coverage>`,
    );
    const parsedC = parseCoverageFile(clover);
    assert.equal(parsedC.format, "clover");
    assert.equal(parsedC.files["src/Order.php"].lines_hit, 1);
    assert.equal(parsedC.files["src/Order.php"].lines_found, 2);

    // Cobertura XML with duplicate <methods> lines does not double-count branches
    const cob = writeFile(
      dir,
      "cob.xml",
      `<coverage><packages><package><classes><class filename="app.py"><methods><method name="f"><lines><line number="1" hits="1" condition-coverage="50% (1/2)"/></lines></method></methods><lines><line number="1" hits="1" condition-coverage="50% (1/2)"/></lines></class></classes></package></packages></coverage>`,
    );
    const parsedCob = parseCoverageFile(cob);
    assert.equal(parsedCob.files["app.py"].branches_found, 2);
    assert.equal(parsedCob.files["app.py"].branches_hit, 1);

    // Empty / unrecognized JSON throws loudly instead of silently returning 0 files
    const emptyJson = writeFile(dir, "bogus.json", JSON.stringify({ hello: "world" }));
    assert.throws(() => parseCoverageFile(emptyJson), /No measured coverage entries/);

    // pytest.ini-only repo reports pytest.ini manifest
    writeFile(dir, "pytest.ini", "[pytest]\n");
    const disc = discoverRepo(loadConfig(dir));
    assert.equal(disc.detected_tooling.find((t) => t.language === "python")?.manifest, "pytest.ini");
  });
});

test("fails loudly on corrupt ledger, handles CLI flag ordering/glob resolution, and avoids test-detection false positives", () => {
  withTempRepo((dir) => {
    // C4: Production *it.* files and integrations/ dir are NOT tests; *IT.java IS
    assert.equal(isTestFilePath("src/Audit.java"), false);
    assert.equal(isTestFilePath("src/Limit.cs"), false);
    assert.equal(isTestFilePath("src/Init.swift"), false);
    assert.equal(isTestFilePath("src/integrations/stripe.ts"), false);
    assert.equal(isTestFilePath("src/OrderIT.java"), true);

    // C5: Rust top-of-file #[cfg(test)] use does not consume production code; regex.test() is not a test case
    writeFile(
      dir,
      "src/parser.rs",
      `#[cfg(test)]\nuse crate::mock;\npub fn parse(s: &str) -> bool { !s.is_empty() }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn ok() {}\n}\n`,
    );
    writeFile(dir, "src/re.test.ts", `const r = /abc/;\ntest("matches", () => { r.test("abc"); });\n`);
    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });
    assert.equal(fp.inline_test_files[0].prod_loc, 3); // top #[cfg(test)] attr + use line + parse fn
    assert.equal(fp.test_files[0].test_cases, 1); // ignores r.test("abc")

    // C6: collectTargetFiles resolves '.' and absolute in-repo directory paths
    const dotScope = collectTargetFiles(cfg, { targets: ["."] });
    assert.equal(dotScope.files.length, 2);
    const absScope = collectTargetFiles(cfg, { targets: [path.join(dir, "src")] });
    assert.equal(absScope.files.length, 2);

    // C2: Corrupt ledger throws instead of silently wiping, and doctor reports P0 ledger_corrupt
    writeFile(dir, ".certify/config.json", JSON.stringify({ schema: 1, test_command: "npm test", coverage_command: "npm run cov", coverage_artifact: "TestResults/**/coverage.cobertura.xml" }));
    writeFile(dir, ".certify/ledger.json", "{ broken json");
    const cfg2 = loadConfig(dir);
    assert.throws(() => loadLedger(cfg2), /Failed to parse ledger/);
    const doc = runDoctor(cfg2);
    assert.equal(doc.healthy, false);
    assert.equal(doc.issues.some((i) => i.severity === "P0" && i.kind === "ledger_corrupt"), true);

    // C3 + C7: Boolean flags before positional args and config glob artifact resolved against --root
    writeFile(dir, ".certify/ledger.json", JSON.stringify({ schema: 1, next_id: 1, findings: [] }));
    writeFile(
      dir,
      "TestResults/run1/coverage.cobertura.xml",
      `<coverage><packages><package><classes><class filename="src/a.cs"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`,
    );
    const scoreFile = writeFile(dir, "f.json", JSON.stringify([{ category: "signal", severity: "P2" }]));
    const scoreOut = execFileSync(CLI_BIN, ["score", "--json", scoreFile], { encoding: "utf8" });
    assert.equal(JSON.parse(scoreOut).rating, 3);

    const covOut = execFileSync(CLI_BIN, ["--json", "coverage", "summary", `--root=${dir}`], {
      cwd: os.tmpdir(),
      encoding: "utf8",
    });
    assert.equal(JSON.parse(covOut).summary.lines.hit, 1);
  });
});
