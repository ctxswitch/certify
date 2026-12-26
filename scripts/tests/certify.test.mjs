import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { globMatch, loadConfig } from "../../skills/certify/scripts/certify_cli/core/config.mjs";
import { addFindings, listFindings, loadLedger, openSummary, updateFinding } from "../../skills/certify/scripts/certify_cli/core/ledger.mjs";
import { ALL_CATEGORIES, computeScore, medianRating, worstSeverityRating } from "../../skills/certify/scripts/certify_cli/core/scoring.mjs";
import {
  collectGitDiff,
  collectTargetFiles,
  isTestFilePath,
  isTestHelperPath,
  splitInlineTests,
  walkRepoFiles,
} from "../../skills/certify/scripts/certify_cli/analysis/files.mjs";
import { measureFootprint } from "../../skills/certify/scripts/certify_cli/analysis/footprint.mjs";
import { buildOrUpdateTestGraph, projectTestGraph } from "../../skills/certify/scripts/certify_cli/analysis/graph.mjs";
import { discoverRepo } from "../../skills/certify/scripts/certify_cli/analysis/discover.mjs";
import { runDoctor } from "../../skills/certify/scripts/certify_cli/analysis/doctor.mjs";
import { parseCoverageFile } from "../../skills/certify/scripts/certify_cli/coverage/parsers.mjs";
import { compareCoverage, filterCoverageReport, uncoveredClusters } from "../../skills/certify/scripts/certify_cli/coverage/compare.mjs";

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

test("measures factual test footprint and inline tests across all 13 languages", () => {
  withTempRepo((dir) => {
    writeFile(
      dir,
      "src/lib.rs",
      `pub fn add(a: i32, b: i32) -> i32 { a + b }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn adds() { assert_eq!(add(1, 2), 3); }\n  #[tokio::test]\n  async fn async_case() {}\n}\n`,
    );
    writeFile(dir, "src/app.test.ts", `test("a", () => {});\nit("b", () => {});\n`);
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
    assert.equal(fp.inline_test_file_count, 2);
    assert.equal(fp.test_cases, 18);
    assert.equal(Object.keys(fp.by_language).length, 13);
    assert.deepEqual(fp.reliability_signals, []);
    assert.deepEqual(fp.structure_signals, []);
  });
});

test("emits comment-safe 13-language reliability, scaffolding redeclaration, mock, and structure signals", () => {
  withTempRepo((dir) => {
    // 1. Reliability signals across multiple language families (and comment/ephemeral-port exclusions)
    writeFile(
      dir,
      "src/lib.rs",
      `pub fn ok() -> bool { true }\n#[cfg(test)]\nmod tests {\n  // std::thread::sleep(Duration::from_millis(99));\n  #[test]\n  fn a() {\n    let _ = "127.0.0.1:0";\n    std::thread::sleep(std::time::Duration::from_millis(5));\n    std::env::set_var("K", "V");\n  }\n}\n`,
    );
    writeFile(
      dir,
      "src/app.test.ts",
      `/* setTimeout(() => {}, 10); */\ntest("a", () => { process.env.API_KEY = "x"; const u = "http://localhost:8080/api"; const p = "/tmp/shared.db"; setTimeout(() => {}, 10); Math.random(); Date.now(); });\n`,
    );
    writeFile(
      dir,
      "pkg/net_test.go",
      `package pkg\nfunc TestNet(t *testing.T) { t.Setenv("SAFE", "1"); os.Setenv("LEAK", "1"); time.Sleep(5); _ = time.Now(); _ = rand.Intn(5) }\n`,
    );
    writeFile(
      dir,
      "tests/test_clock.py",
      `# time.sleep(1)\ndef test_clock():\n    time.sleep(0.1)\n    os.environ["X"] = "1"\n    return datetime.now()\n`,
    );
    writeFile(
      dir,
      "src/test/java/OrderTest.java",
      `class OrderTest {\n  @Test\n  void checks() {\n    Thread.sleep(5);\n    System.setProperty("a", "b");\n  }\n}\n`,
    );
    writeFile(
      dir,
      "MyApp.Tests/AuthTests.cs",
      `class AuthTests {\n  [Fact]\n  void Checks() {\n    Task.Delay(5);\n    var x = DateTime.UtcNow;\n  }\n}\n`,
    );
    writeFile(
      dir,
      "spec/user_spec.rb",
      `it "waits" do\n  sleep(1)\n  ENV["FOO"] = "bar"\nend\n`,
    );
    writeFile(
      dir,
      "src/calc.zig",
      `pub fn f() void {}\ntest "sleeps" {\n  std.time.sleep(10);\n}\n`,
    );

    // 2. Scaffolding symbol inventory + exact redeclaration detection (no hardcoded prefix lists)
    writeFile(dir, "tests/common/helpers.rs", "pub async fn boot_cluster() {}\npub struct TestCluster;\n");
    writeFile(
      dir,
      "tests/dup_cluster_test.rs",
      [
        "async fn boot_cluster() {}",
        "#[test] fn rejects_empty_key() { assert!(true); }",
        "#[test] fn rejects_long_key() { assert!(true); }",
        "#[test] fn rejects_bad_chars() { assert!(true); }",
        "#[test] fn rejects_uppercase() { assert!(true); }",
      ].join("\n"),
    );

    // 3. Long test spans across non-Rust/JS languages (Java + Zig) and repeated test doubles across TS + Java
    const javaBody = Array.from({ length: 122 }, (_, i) => `    int v${i} = ${i};`).join("\n");
    writeFile(
      dir,
      "src/test/java/BigWorkflowTest.java",
      `class BigWorkflowTest {\n  @Test\n  void giantFlow() {\n    String s = "not a } brace";\n${javaBody}\n  }\n}\n`,
    );
    for (const n of ["A", "B", "C"]) {
      const extra = n === "A" ? 'vi.mock("@/x", () => ({}));\nvi.mock("@/y", () => ({}));\nvi.mock("@/z", () => ({}));\n' : "";
      writeFile(dir, `ui/${n}.test.ts`, `vi.mock("@/api", () => ({}));\n${extra}it("ok", () => {});\n`);
    }

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });

    const relByFile = new Map(fp.reliability_signals.map((r) => [r.file, r]));
    // Rust comment ignored, :0 ephemeral port ignored, real sleep + env caught
    assert.deepEqual(relByFile.get("src/lib.rs"), {
      file: "src/lib.rs",
      language: "rust",
      sleep_calls: 1,
      wall_clock_calls: 0,
      unseeded_random: 0,
      env_mutations: 1,
      fixed_temp_paths: 0,
      hardcoded_ports: 0,
    });
    // Go t.Setenv ignored, os.Setenv + sleep + clock + rand caught
    assert.equal(relByFile.get("pkg/net_test.go").env_mutations, 1);
    assert.equal(relByFile.get("pkg/net_test.go").sleep_calls, 1);
    assert.equal(relByFile.get("pkg/net_test.go").wall_clock_calls, 1);
    assert.equal(relByFile.get("pkg/net_test.go").unseeded_random, 1);
    // Python, Java, C#, Ruby, Zig all emit reliability signals
    assert.equal(relByFile.get("tests/test_clock.py").sleep_calls, 1);
    assert.equal(relByFile.get("src/test/java/OrderTest.java").sleep_calls, 1);
    assert.equal(relByFile.get("MyApp.Tests/AuthTests.cs").wall_clock_calls, 1);
    assert.equal(relByFile.get("spec/user_spec.rb").env_mutations, 1);
    assert.equal(relByFile.get("src/calc.zig").sleep_calls, 1);

    // Scaffolding inventory includes declared symbols and catches redeclaration even when scoped
    const helperEntry = fp.existing_scaffolding.find((h) => h.file === "tests/common/helpers.rs");
    assert.deepEqual(helperEntry.symbols, ["TestCluster", "boot_cluster"]);
    const scopedFp = measureFootprint(cfg, { targets: ["tests/dup_cluster_test.rs"] });
    assert.equal(
      scopedFp.redeclared_helpers.some((r) => r.symbol === "boot_cluster" && r.in_scaffolding === true),
      true,
    );

    // Structure signals catch Java long test (string-safe) and Rust repetitive small tests
    const structByFile = new Map(fp.structure_signals.map((s) => [s.file, s]));
    assert.equal(structByFile.get("src/test/java/BigWorkflowTest.java").long_tests[0].name, "giantFlow");
    assert.deepEqual(structByFile.get("tests/dup_cluster_test.rs").similar_small_tests, [{ stem: "rejects", count: 4 }]);

    // Mock signals catch repeated targets across 3 files and heavy-mock single file
    assert.equal(fp.mock_signals.repeated_doubles[0].target, "@/api");
    assert.equal(fp.mock_signals.repeated_doubles[0].count, 3);
    assert.equal(fp.mock_signals.heavy_mock_files[0].file, "ui/A.test.ts");
  });
});

test("avoids false positives on production filenames, generic dirs, Rust #[cfg(not(test))], and regex.test()", () => {
  withTempRepo((dir) => {
    assert.equal(isTestFilePath("src/Audit.java"), false);
    assert.equal(isTestFilePath("src/Latest.java"), false);
    assert.equal(isTestFilePath("src/Limit.cs"), false);
    assert.equal(isTestFilePath("src/Fastest.cs"), false);
    assert.equal(isTestFilePath("src/Init.swift"), false);
    assert.equal(isTestFilePath("src/Contest.swift"), false);
    assert.equal(isTestFilePath("src/Protest.php"), false);
    assert.equal(isTestFilePath("src/integrations/stripe.ts"), false);
    assert.equal(isTestFilePath("src/integration/stripe.ts"), false);
    assert.equal(isTestFilePath("src/spec/parser.ts"), false);
    assert.equal(isTestFilePath("src/OrderIT.java"), true);
    assert.equal(isTestFilePath("src/OrderTest.java"), true);
    assert.equal(isTestFilePath("spec/user_spec.rb"), true);

    // Honors configured suites[].test_paths and source_paths first
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        suites: [{ name: "custom", language: "typescript", source_paths: ["src/**"], test_paths: ["qa/**"] }],
      }),
    );
    const customCfg = loadConfig(dir);
    assert.equal(isTestFilePath("qa/checkout_flow.ts", customCfg), true);
    assert.equal(isTestFilePath("src/Latest.java", customCfg), false);

    // Rust #[cfg(not(test))], raw strings, and nested block comments do not trigger false inline test splits
    const rustSrc = [
      `#[cfg(not(test))]`,
      `pub fn prod_only() -> &'static str { r#"#[cfg(test)] mod fake {}"# }`,
      `/* outer /* #[cfg(test)] mod nested {} */ */`,
      `#[cfg(test)]`,
      `use crate::mock;`,
      `pub fn parse(s: &str) -> bool { !s.is_empty() }`,
      `#[cfg(test)]`,
      `mod tests {`,
      `  #[test]`,
      `  fn ok() {}`,
      `}`,
      ``,
    ].join("\n");
    const split = splitInlineTests(rustSrc, "rust");
    assert.match(split.prodText, /pub fn prod_only/);
    assert.match(split.prodText, /pub fn parse/);
    assert.doesNotMatch(split.testText, /prod_only/);
    assert.match(split.testText, /fn ok/);

    writeFile(dir, "src/parser.rs", rustSrc);
    writeFile(dir, "src/re.test.ts", `const r = /abc/;\ntest("matches", () => { r.test("abc"); });\n`);
    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });

    assert.equal(fp.inline_test_files[0].test_cases, 1);
    assert.equal(fp.test_files[0].test_cases, 1);

    const dotScope = collectTargetFiles(cfg, { targets: ["."] });
    assert.equal(dotScope.files.length, 2);
    const absScope = collectTargetFiles(cfg, { targets: [path.join(dir, "src")] });
    assert.equal(absScope.files.length, 2);
  });
});

test("discovers manifests, monorepo subdirs, package runners, and suggested commands across ecosystems", () => {
  withTempRepo((dir) => {
    writeFile(dir, "Cargo.toml", `[package]\nname = "demo"\n`);
    writeFile(dir, "go.mod", `module example.com/demo\n`);
    writeFile(dir, "pyproject.toml", `[project]\nname = "demo"\n`);
    writeFile(dir, "build.zig", `const std = @import("std");\n`);
    writeFile(dir, "src/main.rs", `fn main() {}\n`);

    const res = discoverRepo(loadConfig(dir));
    assert.deepEqual(
      res.detected_tooling.map((t) => t.language),
      ["rust", "go", "python", "zig"],
    );
    assert.equal(res.suggested_defaults.test_command, "cargo test");
    assert.match(res.suggested_defaults.coverage_command, /cargo llvm-cov --lcov/);
    assert.equal(res.detected_tooling.find((t) => t.language === "zig").coverage_command, "");
  });

  // Workspace Cargo.toml + monorepo subdir with bun.lock
  withTempRepo((dir) => {
    writeFile(dir, "Cargo.toml", `[workspace]\nmembers = ["crates/a"]\n`);
    writeFile(dir, "ui/package.json", JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { typescript: "5", vitest: "2" } }));
    writeFile(dir, "ui/bun.lock", "");

    const res = discoverRepo(loadConfig(dir));
    const rust = res.detected_tooling.find((t) => t.language === "rust");
    const ui = res.detected_tooling.find((t) => t.manifest === "ui/package.json");
    assert.equal(rust.test_command, "cargo test --workspace");
    assert.match(rust.coverage_command, /--workspace/);
    assert.equal(ui.language, "typescript");
    assert.equal(ui.test_command, "cd ui && bun run test");
    assert.equal(ui.coverage_artifact, "ui/coverage/lcov.info");
  });

  // Pure C CMake repo vs C++ repo
  withTempRepo((dir) => {
    writeFile(dir, "CMakeLists.txt", "project(demo C)\n");
    writeFile(dir, "src/main.c", "int main(void) { return 0; }\n");
    const res = discoverRepo(loadConfig(dir));
    assert.equal(res.detected_tooling[0].language, "c");
  });

  withTempRepo((dir) => {
    writeFile(dir, "pytest.ini", "[pytest]\n");
    const disc = discoverRepo(loadConfig(dir));
    assert.equal(disc.detected_tooling.find((t) => t.language === "python")?.manifest, "pytest.ini");
  });
});

test("parses LCOV, Go coverprofile, Cobertura, Istanbul-final, and LLVM-cov JSON and enforces per-file non-regression", () => {
  withTempRepo((dir) => {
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

    // Duplicate SF: records in LCOV accumulate BRF/BRH/FNF/FNH rather than overwriting
    const dupLcov = writeFile(
      dir,
      "dup.lcov",
      [
        "SF:src/multi.js",
        "DA:1,1",
        "BRF:2",
        "BRH:1",
        "FNF:1",
        "FNH:1",
        "end_of_record",
        "SF:src/multi.js",
        "DA:2,1",
        "BRF:2",
        "BRH:2",
        "FNF:1",
        "FNH:0",
        "end_of_record",
      ].join("\n"),
    );
    const parsedDup = parseCoverageFile(dupLcov, { repoRoot: dir });
    assert.equal(parsedDup.files["src/multi.js"].branches_found, 4);
    assert.equal(parsedDup.files["src/multi.js"].branches_hit, 3);
    assert.equal(parsedDup.files["src/multi.js"].functions_found, 2);
    assert.equal(parsedDup.files["src/multi.js"].functions_hit, 1);

    // Go coverprofile strips go.mod module prefix when repoRoot has go.mod
    writeFile(dir, "go.mod", "module github.com/acme/demo\n");
    const goCov = writeFile(
      dir,
      "cover.out",
      "mode: count\ngithub.com/acme/demo/pkg/a.go:10.1,12.2 2 1\ngithub.com/acme/demo/pkg/a.go:14.1,15.2 1 0\n",
    );
    const parsedGo = parseCoverageFile(goCov, { repoRoot: dir });
    assert.equal(parsedGo.format, "gocover");
    assert.equal(parsedGo.files["pkg/a.go"].lines_hit, 3);
    assert.equal(parsedGo.files["pkg/a.go"].lines_found, 5);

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

test("parses JaCoCo, Clover, and Cobertura-with-methods XML accurately and rejects empty reports", () => {
  withTempRepo((dir) => {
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

    const clover = writeFile(
      dir,
      "clover.xml",
      `<coverage generated="1"><project><file name="src/Order.php"><line num="5" type="stmt" count="2"/><line num="6" type="stmt" count="0"/></file></project></coverage>`,
    );
    const parsedC = parseCoverageFile(clover);
    assert.equal(parsedC.format, "clover");
    assert.equal(parsedC.files["src/Order.php"].lines_hit, 1);
    assert.equal(parsedC.files["src/Order.php"].lines_found, 2);

    const cob = writeFile(
      dir,
      "cob.xml",
      `<coverage><packages><package><classes><class filename="app.py"><methods><method name="f"><lines><line number="1" hits="1" condition-coverage="50% (1/2)"/></lines></method></methods><lines><line number="1" hits="1" condition-coverage="50% (1/2)"/></lines></class></classes></package></packages></coverage>`,
    );
    const parsedCob = parseCoverageFile(cob);
    assert.equal(parsedCob.files["app.py"].branches_found, 2);
    assert.equal(parsedCob.files["app.py"].branches_hit, 1);

    const emptyJson = writeFile(dir, "bogus.json", JSON.stringify({ hello: "world" }));
    assert.throws(() => parseCoverageFile(emptyJson), /No measured coverage entries/);
  });
});

test("computes 1-4 monotonic worst-severity ratings across all 5 categories", () => {
  assert.deepEqual(ALL_CATEGORIES, ["coverage", "assertions", "redundancy", "signal", "reliability"]);
  assert.equal(worstSeverityRating([]), 4);
  assert.equal(medianRating, worstSeverityRating);
  assert.equal(worstSeverityRating(["P0", "P1"]), 1);
  assert.equal(worstSeverityRating(["P0", "P3", "P3"]), 1);
  assert.equal(worstSeverityRating(["P0", "P2", "P2"]), 1);
  assert.equal(worstSeverityRating(["P1", "P2"]), 2);
  assert.equal(worstSeverityRating(["P2", "P3", "P3"]), 3);
  assert.equal(worstSeverityRating(["P3", "P3"]), 4);

  const score = computeScore([
    { category: "coverage", severity: "P0", status: "open" },
    { category: "coverage", severity: "P3", status: "open" },
    { category: "coverage", severity: "P3", status: "open" },
    { category: "coupling", severity: "P1", status: "open" },
    { category: "signal", severity: "P2", status: "fixed" },
  ]);
  assert.equal(score.rating, 1);
  assert.equal(score.categories.coverage.rating, 1);
  assert.equal(score.categories.assertions.rating, 2);
  assert.equal(score.categories.signal.rating, 4);
});

test("persists ledger deduplication, severity upgrades, staleness, notes, and fails loudly on corruption", () => {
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

    const dup = addFindings(cfg, [
      { category: "signal", severity: "P1", files: ["tests/auth.test.js"], title: "Zero-assertion smoke test" },
    ]);
    assert.equal(dup.added.length, 0);
    assert.equal(dup.updated.length, 1);
    assert.equal(dup.updated[0].severity, "P1");
    assert.equal(loadLedger(cfg).findings.length, 1);

    writeFile(dir, "tests/auth.test.js", 'test("ok", () => { assert(true); });\n');
    const open = listFindings(cfg, { status: "open" });
    assert.equal(open[0].stale, true);

    const doc = runDoctor(cfg);
    assert.equal(doc.healthy, false);
    assert.equal(doc.issues.some((i) => i.kind === "unused_waiver"), true);
    assert.equal(doc.issues.some((i) => i.kind === "stale_finding"), true);

    const updated = updateFinding(cfg, "T1", { status: "fixed", note: "Added assertion" });
    assert.equal(updated.status, "fixed");
    assert.equal(loadLedger(cfg).findings[0].notes[0].text, "Added assertion");

    writeFile(dir, ".certify/config.json", JSON.stringify({ schema: 1, test_command: "npm test", coverage_command: "npm run cov" }));
    writeFile(dir, ".certify/ledger.json", "{ broken json");
    const cfg2 = loadConfig(dir);
    assert.throws(() => loadLedger(cfg2), /Failed to parse ledger/);
    const corruptDoc = runDoctor(cfg2);
    assert.equal(corruptDoc.healthy, false);
    assert.equal(corruptDoc.issues.some((i) => i.severity === "P0" && i.kind === "ledger_corrupt"), true);
  });
});

test("handles CLI flag ordering, glob coverage artifact resolution, and regression exit codes", () => {
  withTempRepo((dir) => {
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        test_command: "npm test",
        coverage_command: "npm run cov",
        coverage_artifact: "TestResults/**/coverage.cobertura.xml",
        suites: [{ name: "unit", language: "csharp", source_paths: ["src/**"], test_paths: ["tests/**"] }],
        waivers: [{ id: "W1", category: "signal", target: "tests/a.test.js", reason: "ok" }],
      }),
    );
    writeFile(dir, ".certify/ledger.json", JSON.stringify({ schema: 1, next_id: 1, findings: [] }));
    writeFile(
      dir,
      "TestResults/run1/coverage.cobertura.xml",
      `<coverage><packages><package><classes><class filename="src/a.cs"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`,
    );

    const ctxOut = execFileSync(CLI_BIN, ["context", "--root", dir, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(ctxOut).config_exists, true);

    const scoreFile = writeFile(dir, "f.json", JSON.stringify([{ category: "signal", severity: "P2" }]));
    const scoreOut = execFileSync(CLI_BIN, ["score", "--json", scoreFile], { encoding: "utf8" });
    assert.equal(JSON.parse(scoreOut).rating, 3);

    const covOut = execFileSync(CLI_BIN, ["--json", "coverage", "summary", `--root=${dir}`], {
      cwd: os.tmpdir(),
      encoding: "utf8",
    });
    assert.equal(JSON.parse(covOut).summary.lines.hit, 1);

    const b = writeFile(dir, "b.lcov", "SF:src/auth.js\nDA:1,1\nend_of_record\n");
    const c = writeFile(dir, "c.lcov", "SF:src/auth.js\nDA:1,0\nend_of_record\n");
    const cmp = spawnSync(CLI_BIN, ["coverage", "compare", b, c, "--root", dir], { encoding: "utf8" });
    assert.equal(cmp.status, 2);
    assert.match(cmp.stdout, /REGRESSED/);
  });
});

test("walks git repos respecting .gitignore, assembles git diffs, and scopes targets by diff/suite/file/glob", () => {
  withTempRepo((dir) => {
    const git = (args) =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });

    git(["init", "-b", "main"]);
    writeFile(dir, ".gitignore", "ignored.js\n");
    writeFile(dir, "ignored.js", "export const hidden = true;\n");
    writeFile(dir, "src/a.js", "export const a = 1;\n");
    writeFile(dir, "src/deleted.js", "export const gone = 1;\n");
    writeFile(dir, "tests/a.test.js", 'test("a", () => {});\n');
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        base_branch: "main",
        suites: [{ name: "core", language: "javascript", source_paths: ["src/**"], test_paths: ["tests/**"] }],
      }),
    );
    git(["add", ".gitignore", "src/a.js", "src/deleted.js", "tests/a.test.js", ".certify/config.json"]);
    git(["commit", "-m", "initial"]);

    // Staged change, unstaged change, deleted tracked file, and untracked file
    writeFile(dir, "src/a.js", "export const a = 2;\n");
    git(["add", "src/a.js"]);
    writeFile(dir, "tests/a.test.js", 'test("a", () => { return 2; });\n');
    fs.unlinkSync(path.join(dir, "src/deleted.js"));
    writeFile(dir, "src/new.js", "export const n = 3;\n");

    const cfg = loadConfig(dir);
    const walked = walkRepoFiles(cfg);
    assert.equal(walked.includes("ignored.js"), false);
    assert.equal(walked.includes("src/a.js"), true);
    assert.equal(walked.includes("src/new.js"), true);

    const diffRes = collectGitDiff(cfg, "main");
    assert.equal(diffRes.changed_files.includes("src/deleted.js"), false);
    assert.equal(diffRes.changed_files.includes("src/a.js"), true);
    assert.equal(diffRes.untracked_files.includes("src/new.js"), true);
    assert.match(diffRes.diff, /# Staged changes/);
    assert.match(diffRes.diff, /# Unstaged working-tree changes/);
    assert.match(diffRes.diff, /# Untracked files/);

    assert.equal(collectTargetFiles(cfg, { useDiff: true }).files.includes("src/new.js"), true);
    assert.equal(collectTargetFiles(cfg, { targets: ["core"] }).files.includes("src/a.js"), true);
    assert.deepEqual(collectTargetFiles(cfg, { targets: ["src/a.js"] }).files, ["src/a.js"]);
    assert.deepEqual(collectTargetFiles(cfg, { targets: ["tests/*.test.js"] }).files, ["tests/a.test.js"]);
  });
});

test("detects file_missing, newly covered files, and function/branch gains and regressions in compareCoverage", () => {
  const base = {
    format: "lcov",
    files: {
      "src/keep.js": {
        lines: { 1: 1, 2: 0 },
        lines_found: 2,
        lines_hit: 1,
        branches_found: 2,
        branches_hit: 1,
        functions_found: 2,
        functions_hit: 2,
      },
      "src/vanished.js": {
        lines: { 10: 2 },
        lines_found: 1,
        lines_hit: 1,
        branches_found: null,
        branches_hit: null,
        functions_found: null,
        functions_hit: null,
      },
    },
  };
  const curr = {
    format: "lcov",
    files: {
      "src/keep.js": {
        lines: { 1: 1, 2: 1 },
        lines_found: 2,
        lines_hit: 2,
        branches_found: 2,
        branches_hit: 2,
        functions_found: 2,
        functions_hit: 1,
      },
      "src/added.js": {
        lines: { 3: 1 },
        lines_found: 1,
        lines_hit: 1,
        branches_found: null,
        branches_hit: null,
        functions_found: null,
        functions_hit: null,
      },
    },
  };

  const diff = compareCoverage(base, curr);
  assert.equal(diff.regressed, true);
  assert.equal(
    diff.regressions.some((r) => r.file === "src/vanished.js" && r.metric === "file_missing" && r.lost_lines.includes(10)),
    true,
  );
  assert.equal(
    diff.regressions.some((r) => r.file === "src/keep.js" && r.metric === "functions" && r.baseline === 2 && r.current === 1),
    true,
  );
  assert.equal(
    diff.gains.some((g) => g.file === "src/keep.js" && g.metric === "branches" && g.current === 2),
    true,
  );
  assert.equal(
    diff.gains.some((g) => g.file === "src/added.js" && g.newly_covered_lines.includes(3)),
    true,
  );

  // Function gain path
  const funcGain = compareCoverage(
    { format: "lcov", files: { "src/a.js": { lines: { 1: 1 }, lines_found: 1, lines_hit: 1, branches_found: null, branches_hit: null, functions_found: 2, functions_hit: 1 } } },
    { format: "lcov", files: { "src/a.js": { lines: { 1: 1 }, lines_found: 1, lines_hit: 1, branches_found: null, branches_hit: null, functions_found: 2, functions_hit: 2 } } },
  );
  assert.equal(funcGain.regressed, false);
  assert.equal(funcGain.gains.some((g) => g.metric === "functions" && g.current === 2), true);

  // filterFile excludes test files and test helpers so pruning an instrumented helper never triggers file_missing
  const withHelper = {
    format: "lcov",
    files: {
      "src/app.js": { lines: { 1: 1 }, lines_found: 1, lines_hit: 1, branches_found: null, branches_hit: null, functions_found: null, functions_hit: null },
      "tests/helpers.js": { lines: { 1: 1, 2: 0 }, lines_found: 2, lines_hit: 1, branches_found: null, branches_hit: null, functions_found: null, functions_hit: null },
    },
  };
  const afterPrune = {
    format: "lcov",
    files: {
      "src/app.js": { lines: { 1: 1 }, lines_found: 1, lines_hit: 1, branches_found: null, branches_hit: null, functions_found: null, functions_hit: null },
    },
  };
  const prodOnlyFilter = (f) => !isTestFilePath(f) && !isTestHelperPath(f);
  const filteredDiff = compareCoverage(withHelper, afterPrune, { filterFile: prodOnlyFilter });
  assert.equal(filteredDiff.regressed, false);
  assert.equal(Object.keys(filterCoverageReport(withHelper, prodOnlyFilter).files).length, 1);
});

test("reports all runDoctor diagnostics and treats P3-only advisories as healthy", () => {
  // Missing config -> P0
  withTempRepo((dir) => {
    const res = runDoctor(loadConfig(dir));
    assert.equal(res.healthy, false);
    assert.equal(res.issues[0].severity, "P0");
    assert.equal(res.issues[0].kind, "missing_config");
  });

  // Missing commands, dead globs, waiver missing reason, orphaned finding
  withTempRepo((dir) => {
    writeFile(dir, "src/app.js", "export const x = 1;\n");
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        suites: [{ name: "s", language: "javascript", source_paths: ["missing_src/**"], test_paths: ["missing_tests/**"] }],
        waivers: [{ id: "W1", category: "signal", target: "src/app.js", reason: "" }],
      }),
    );
    const cfg = loadConfig(dir);
    addFindings(cfg, [{ category: "signal", severity: "P2", files: ["tests/gone.test.js"], title: "Orphan" }]);
    const res = runDoctor(cfg);
    const kinds = new Set(res.issues.map((i) => i.kind));
    assert.equal(res.healthy, false);
    assert.equal(kinds.has("missing_test_command"), true);
    assert.equal(kinds.has("missing_coverage_command"), true);
    assert.equal(kinds.has("dead_glob"), true);
    assert.equal(kinds.has("waiver_missing_reason"), true);
    assert.equal(kinds.has("orphaned_finding"), true);
  });

  // Clean repo + P3-only advisories (leftover run cache + stale finding) remain healthy=true
  withTempRepo((dir) => {
    writeFile(dir, "src/app.js", "export const x = 1;\n");
    writeFile(dir, "tests/app.test.js", 'test("x", () => {});\n');
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        test_command: "npm test",
        coverage_command: "npm run cov",
        suites: [{ name: "s", language: "javascript", source_paths: ["src/**"], test_paths: ["tests/**"] }],
      }),
    );
    writeFile(dir, ".cache/certify/run1/run.md", "# run\n");
    const cfg = loadConfig(dir);
    const res = runDoctor(cfg);
    assert.equal(res.healthy, true);
    assert.equal(res.issues.some((i) => i.severity === "P3" && i.kind === "leftover_run_cache"), true);
  });
});

test("executes CLI ledger, doctor, diff, footprint, discover, coverage, and error exit contracts", () => {
  withTempRepo((dir) => {
    writeFile(dir, "src/app.js", "export const a = 1;\n");
    writeFile(dir, "tests/app.test.js", 'test("a", () => {});\n');
    writeFile(dir, "coverage/lcov.info", "SF:src/app.js\nDA:1,1\nend_of_record\n");
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        test_command: "npm test",
        coverage_command: "npm run cov",
        coverage_artifact: "coverage/lcov.info",
        suites: [{ name: "cli", language: "javascript", source_paths: ["src/**"], test_paths: ["tests/**"] }],
      }),
    );

    // discover & footprint
    const discOut = execFileSync(CLI_BIN, ["discover", "--root", dir, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(discOut).config_exists, true);
    const fpOut = execFileSync(CLI_BIN, ["footprint", "--root", dir, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(fpOut).test_file_count, 1);

    // ledger add ({ findings } wrapper), list with filters, update valid + unknown ID
    const findingsFile = writeFile(
      dir,
      "findings.json",
      JSON.stringify({
        findings: [{ category: "signal", severity: "P2", suite: "cli", files: ["tests/app.test.js"], title: "Smoke" }],
      }),
    );
    const addOut = execFileSync(CLI_BIN, ["ledger", "add", findingsFile, "--source", "review", "--root", dir, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(addOut).added[0].id, "T1");

    const listOut = execFileSync(
      CLI_BIN,
      ["ledger", "list", "--status", "open", "--suite", "cli", "--category", "signal", "--root", dir, "--json"],
      { encoding: "utf8" },
    );
    assert.equal(JSON.parse(listOut).findings.length, 1);

    const updOut = execFileSync(
      CLI_BIN,
      ["ledger", "update", "T1", "--status", "fixed", "--note", "done", "--root", dir, "--json"],
      { encoding: "utf8" },
    );
    assert.equal(JSON.parse(updOut).status, "fixed");

    const badUpd = spawnSync(CLI_BIN, ["ledger", "update", "T999", "--status", "fixed", "--root", dir], { encoding: "utf8" });
    assert.equal(badUpd.status, 1);
    assert.match(badUpd.stderr, /not found/);

    // doctor healthy (exit 0) and unhealthy (exit 1), diff --out --json, non-glob coverage summary, clean compare (exit 0)
    const docOk = spawnSync(CLI_BIN, ["doctor", "--root", dir], { encoding: "utf8" });
    assert.equal(docOk.status, 0);
    assert.match(docOk.stdout, /Healthy:/);

    withTempRepo((emptyDir) => {
      const docBad = spawnSync(CLI_BIN, ["doctor", "--root", emptyDir], { encoding: "utf8" });
      assert.equal(docBad.status, 1);
      assert.match(docBad.stdout, /Found 1 issue/);
    });

    const diffPath = path.join(dir, "out.patch");
    const diffOut = execFileSync(CLI_BIN, ["diff", "--out", diffPath, "--root", dir, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(diffOut).out, diffPath);

    const covSum = execFileSync(CLI_BIN, ["coverage", "summary", "--root", dir, "--json"], { cwd: os.tmpdir(), encoding: "utf8" });
    assert.equal(JSON.parse(covSum).summary.lines.hit, 1);

    const cmpOk = spawnSync(
      CLI_BIN,
      ["coverage", "compare", path.join(dir, "coverage/lcov.info"), path.join(dir, "coverage/lcov.info"), "--root", dir, "--json"],
      { encoding: "utf8" },
    );
    assert.equal(cmpOk.status, 0);
    assert.equal(JSON.parse(cmpOk.stdout).regressed, false);

    // Unknown command exits 1 via top-level error handler
    const unknown = spawnSync(CLI_BIN, ["no-such-cmd", "--root", dir], { encoding: "utf8" });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown command/);
  });
});

test("detects Node package.json precedence, secondary ecosystem manifests, and empty repo defaults", () => {
  // Node precedence cases
  const nodeCases = [
    {
      pkg: { scripts: { test: "vitest", "test:coverage": "vitest --coverage" }, devDependencies: { typescript: "5" } },
      expectLang: "typescript",
      expectCov: "npm run test:coverage",
    },
    {
      pkg: { scripts: { test: "vitest run" }, devDependencies: { vitest: "2", typescript: "5" } },
      expectLang: "typescript",
      expectCov: /vitest run --coverage/,
    },
    {
      pkg: { devDependencies: { jest: "29" } },
      expectLang: "javascript",
      expectCov: /npx jest --coverage/,
    },
    {
      pkg: { scripts: { test: "node a.js" }, devDependencies: { c8: "10" } },
      expectLang: "javascript",
      expectCov: /npx c8/,
    },
    {
      pkg: { scripts: { test: "node --test tests/app.test.mjs" } },
      expectLang: "javascript",
      expectCov: /^node --test --experimental-test-coverage.*tests\/app\.test\.mjs$/,
    },
  ];

  for (const tc of nodeCases) {
    withTempRepo((dir) => {
      writeFile(dir, "package.json", JSON.stringify(tc.pkg));
      const res = discoverRepo(loadConfig(dir));
      assert.equal(res.detected_tooling[0].language, tc.expectLang);
      if (tc.expectCov instanceof RegExp) assert.match(res.detected_tooling[0].coverage_command, tc.expectCov);
      else assert.equal(res.detected_tooling[0].coverage_command, tc.expectCov);
    });
  }

  // Malformed package.json + empty repo fallback
  withTempRepo((dir) => {
    writeFile(dir, "package.json", "{ invalid");
    const res = discoverRepo(loadConfig(dir));
    assert.equal(res.detected_tooling.length, 0);
    assert.equal(res.suggested_defaults.test_command, "");
  });

  // Secondary ecosystems (Maven, Gradle Kotlin, C#, CMake, Ruby RSpec & Rake, PHP, Swift)
  withTempRepo((dir) => {
    writeFile(dir, "pom.xml", "<project/>");
    writeFile(dir, "App.csproj", "<Project/>");
    writeFile(dir, "CMakeLists.txt", "project(demo)");
    writeFile(dir, "Gemfile", 'source "https://rubygems.org"');
    writeFile(dir, "spec/a_spec.rb", 'it "ok" do end');
    writeFile(dir, "composer.json", "{}");
    writeFile(dir, "Package.swift", "// swift");
    const res = discoverRepo(loadConfig(dir));
    const byLang = Object.fromEntries(res.detected_tooling.map((t) => [t.language, t]));
    assert.equal(byLang.java.coverage_format, "jacoco");
    assert.equal(byLang.csharp.coverage_format, "cobertura");
    assert.equal(byLang.cpp.coverage_format, "lcov");
    assert.equal(byLang.ruby.test_command, "bundle exec rspec");
    assert.equal(byLang.php.coverage_format, "clover");
    assert.equal(byLang.swift.test_command, "swift test");
    assert.equal(byLang.swift.coverage_command, "");
  });

  withTempRepo((dir) => {
    writeFile(dir, "build.gradle.kts", "plugins {}");
    writeFile(dir, "Gemfile", "");
    const res = discoverRepo(loadConfig(dir));
    const byLang = Object.fromEntries(res.detected_tooling.map((t) => [t.language, t]));
    assert.equal(byLang.kotlin.manifest, "build.gradle.kts");
    assert.equal(byLang.ruby.test_command, "bundle exec rake test");
  });
});

test("parses Istanbul coverage-summary.json, respects explicit format hints, and rejects unrecognized formats", () => {
  withTempRepo((dir) => {
    const summaryFile = writeFile(
      dir,
      "coverage-summary.json",
      JSON.stringify({
        total: { lines: { total: 10, covered: 8 } },
        "src/service.ts": {
          lines: { total: 10, covered: 8 },
          branches: { total: 4, covered: 3 },
          functions: { total: 2, covered: 2 },
        },
      }),
    );
    const parsed = parseCoverageFile(summaryFile, { format: "json" });
    assert.equal(parsed.format, "istanbul-summary");
    assert.equal("total" in parsed.files, false);
    assert.equal(parsed.files["src/service.ts"].lines_hit, 8);
    assert.equal(parsed.files["src/service.ts"].branches_hit, 3);
    assert.equal(parsed.files["src/service.ts"].functions_hit, 2);

    const lcov = writeFile(dir, "a.txt", "SF:src/a.js\nDA:1,1\nend_of_record\n");
    assert.equal(parseCoverageFile(lcov, { format: "lcov" }).format, "lcov");

    const garbage = writeFile(dir, "garbage.txt", "not a coverage report at all");
    assert.throws(() => parseCoverageFile(garbage), /Unrecognized coverage report format/);
  });
});

test("evaluates non-stale ledger findings, openSummary counts, filters, unknown IDs, suiteFor specificity, and */? globs", () => {
  withTempRepo((dir) => {
    writeFile(dir, "src/api/auth.js", "export const x = 1;\n");
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        suites: [
          { name: "broad", language: "javascript", source_paths: ["src/**"], test_paths: [] },
          { name: "api", language: "javascript", source_paths: ["src/api/**"], test_paths: [] },
          { name: "api-exact", language: "javascript", source_paths: ["src/api/*.js"], test_paths: [] },
        ],
      }),
    );

    const cfg = loadConfig(dir);
    assert.equal(cfg.suiteFor("src/api/auth.js").name, "api-exact");
    assert.equal(cfg.suiteFor("src/api/sub/deep.js").name, "api");
    assert.equal(globMatch("src/a.js", "src/?.js"), true);
    assert.equal(globMatch("src/ab.js", "src/?.js"), false);
    assert.equal(globMatch("src/sub/a.js", "src/*.js"), false);

    addFindings(cfg, [
      { category: "coverage", severity: "P1", suite: "api", files: ["src/api/auth.js"], title: "Missing denial test" },
    ]);
    const fresh = listFindings(cfg, { status: "open", suite: "api", category: "coverage" });
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].stale, false);

    const summary = openSummary(cfg);
    assert.equal(summary.total, 1);
    assert.equal(summary.stale, 0);
    assert.equal(summary.by_severity.P1, 1);

    assert.equal(updateFinding(cfg, "T999", { status: "fixed" }), null);
  });
});

test("inventories repo-wide test scaffolding and classifies git diffs including inline Rust/Zig tests", () => {
  withTempRepo((dir) => {
    assert.equal(isTestHelperPath("crates/test_utils/src/kube.rs"), true);
    assert.equal(isTestHelperPath("crates/server/tests/server/common/mod.rs"), true);
    assert.equal(isTestHelperPath("ui/src/test/helpers.tsx"), true);
    assert.equal(isTestHelperPath("src/test/java/AuthTestBase.java"), true);
    assert.equal(isTestHelperPath("spec/spec_helper.rb"), true);
    assert.equal(isTestHelperPath("src/app.ts"), false);

    writeFile(dir, "crates/test_utils/src/kube.rs", "pub fn validating_client() {}\n");
    writeFile(dir, "crates/server/tests/server/common/mod.rs", "pub async fn setup() {}\n");
    writeFile(dir, "ui/src/test/helpers.tsx", "export function makeAuthState() { return {}; }\n");
    writeFile(dir, "ui/src/features/A.test.tsx", 'it("renders", () => { expect(1).toBe(1); });\n');
    writeFile(
      dir,
      "crates/server/src/inline_only.rs",
      `pub fn add(a: i32, b: i32) -> i32 { a + b }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn ok() { assert_eq!(super::add(1, 2), 3); }\n}\n`,
    );
    writeFile(
      dir,
      "crates/server/src/prod_edit.rs",
      `#[cfg(not(test))]\npub fn live() -> i32 { 1 }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn ok() {}\n}\n`,
    );
    writeFile(
      dir,
      "src/math.zig",
      `pub fn mul(a: i32, b: i32) i32 { return a * b; }\ntest "mul" {\n  _ = mul(2, 3);\n}\n`,
    );

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });

    // Shared scaffolding is classified as test_helper (never prod) and surfaced in existing_scaffolding
    assert.deepEqual(
      fp.existing_scaffolding.map((h) => h.file),
      [
        "crates/server/tests/server/common/mod.rs",
        "crates/test_utils/src/kube.rs",
        "ui/src/test/helpers.tsx",
      ],
    );
    assert.equal(fp.test_helper_file_count, 3);
    assert.equal(fp.inline_test_file_count, 3);
    assert.equal(fp.prod_file_count, 0);

    // Scoped footprint still returns repo-wide existing_scaffolding
    const scoped = measureFootprint(cfg, { targets: ["ui/src/features/A.test.tsx"] });
    assert.equal(scoped.existing_scaffolding.length, 3);

    // collectGitDiff classifies inline-test-only edits in Rust/Zig as test_files_changed, not prod_files_changed
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    // Edit ONLY inline #[cfg(test)] block in Rust + inline test block in Zig
    writeFile(
      dir,
      "crates/server/src/inline_only.rs",
      `pub fn add(a: i32, b: i32) -> i32 { a + b }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn ok() { assert_eq!(super::add(1, 2), 3); }\n  #[test]\n  fn zero() { assert_eq!(super::add(0, 0), 0); }\n}\n`,
    );
    writeFile(
      dir,
      "src/math.zig",
      `pub fn mul(a: i32, b: i32) i32 { return a * b; }\ntest "mul" {\n  _ = mul(2, 3);\n  _ = mul(0, 5);\n}\n`,
    );
    // Edit production code inside #[cfg(not(test))] + add new prod/test/helper files
    writeFile(
      dir,
      "crates/server/src/prod_edit.rs",
      `#[cfg(not(test))]\npub fn live() -> i32 { 2 }\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn ok() {}\n}\n`,
    );
    writeFile(dir, "crates/server/src/prod_only.rs", "pub fn live() {}\n");
    writeFile(dir, "crates/server/tests/new_test.rs", "#[test] fn ok() {}\n");
    writeFile(dir, "crates/test_utils/src/new_helper.rs", "pub fn h() {}\n");

    const diff = collectGitDiff(loadConfig(dir), "main");
    assert.deepEqual(diff.prod_files_changed, [
      "crates/server/src/prod_edit.rs",
      "crates/server/src/prod_only.rs",
    ]);
    assert.deepEqual(diff.test_files_changed, [
      "crates/server/src/inline_only.rs",
      "crates/server/tests/new_test.rs",
      "src/math.zig",
    ]);
    assert.deepEqual(diff.test_helper_files_changed, ["crates/test_utils/src/new_helper.rs"]);
  });
});

test("builds incremental .certify/graph.json and projects cross-language test relationships accurately", () => {
  withTempRepo((dir) => {
    // Monorepo Rust crate + unrelated sibling crate (verifies no cross-crate false matches)
    writeFile(dir, "crates/core/src/auth.rs", "pub fn verify_token() {}\npub fn unused_export() {}\n");
    writeFile(dir, "crates/core/src/store.rs", "pub fn load_record() {}\n");
    writeFile(dir, "crates/core/src/notify.rs", "pub fn send_alert() {}\n");
    writeFile(dir, "crates/other/src/io.rs", "pub fn accept() {}\npub fn orphan_other_fn() {}\n");
    writeFile(dir, "crates/test_utils/src/net.rs", "pub fn shared_net_fixture() {}\n");

    const bigHelperLines = Array.from({ length: 18 }, (_, i) => `  let _v${i} = ${i};`).join("\n");
    writeFile(
      dir,
      "crates/core/tests/flow_contract.rs",
      [
        "use core::auth;",
        "use core::store;",
        "use core::notify;",
        "use test_utils::net;",
        "use external_crate::http::Client;",
        "",
        "struct MockA;",
        "impl Policy for MockA { fn verify_token(&self) {} }",
        "struct MockB;",
        "impl Policy for MockB { fn verify_token(&self) {} }",
        "struct FixedClock;",
        "impl Clock for FixedClock { fn now(&self) {} }",
        "impl Default for FixedClock { fn default() -> Self { Self } }",
        "",
        "fn local_harness() {",
        bigHelperLines,
        "  shared_net_fixture();",
        "  accept();",
        "}",
        "",
        "#[test]",
        "fn mega_multi_module_test() {",
        "  local_harness();",
        "  auth::verify_token();",
        "  store::load_record();",
        "  notify::send_alert();",
        "  assert_eq!(1, 1);",
        "}",
        "",
        "#[test]",
        "fn overlapping_a() {",
        "  auth::verify_token();",
        "  store::load_record();",
        "  assert!(true);",
        "}",
        "",
        "#[test]",
        "fn overlapping_b() {",
        "  auth::verify_token();",
        "  store::load_record();",
        "}",
      ].join("\n"),
    );

    // Cross-file duplicate Clock mock in another crate
    writeFile(
      dir,
      "crates/other/tests/clock_test.rs",
      "struct ManualClock;\nimpl Clock for ManualClock { fn now(&self) {} }\n#[test]\nfn checks() { assert!(true); }\n",
    );

    // TypeScript + Python duplicate interface mocks (skipping stdlib Error / TestCase)
    writeFile(
      dir,
      "web/src/auth.ts",
      "export function signIn() { return true; }\nexport function neverTested() { return false; }\n",
    );
    writeFile(
      dir,
      "web/src/a.test.ts",
      `import { signIn } from "./auth";\nclass StubAuth implements AuthProvider {}\nclass Boom extends Error {}\nit("signs in", () => { expect(signIn()).toBe(true); });\n`,
    );
    writeFile(
      dir,
      "web/src/b.test.ts",
      `class FakeAuth implements AuthProvider {}\nit("ok", () => { expect(1).toBe(1); });\n`,
    );
    writeFile(
      dir,
      "py/tests/test_repo.py",
      "class FakeRepo(BaseRepo):\n    pass\nclass StubRepo(BaseRepo):\n    pass\nclass MyCase(TestCase):\n    pass\ndef test_ok():\n    assert True\n",
    );
    writeFile(
      dir,
      ".certify/config.json",
      JSON.stringify({
        schema: 1,
        test_command: "cargo test",
        coverage_command: "cargo llvm-cov",
        suites: [{ name: "all", language: "rust", source_paths: ["crates/**"], test_paths: ["crates/**/tests/**"] }],
      }),
    );

    const cfg = loadConfig(dir);

    // Doctor emits P3 missing_graph (still healthy) before graph is saved
    const docBefore = runDoctor(cfg);
    assert.equal(docBefore.healthy, true);
    assert.equal(docBefore.issues.some((i) => i.severity === "P3" && i.kind === "missing_graph"), true);

    // Build & persist via CLI `--save-graph`
    const fpJson = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "--all", "--save-graph", "--root", dir, "--json"], { encoding: "utf8" }),
    );
    assert.equal(fs.existsSync(path.join(dir, ".certify/graph.json")), true);
    assert.equal(fpJson.test_graph.summary.files_indexed > 0, true);

    // Doctor clears missing_graph once persisted
    const docAfter = runDoctor(cfg);
    assert.equal(docAfter.issues.some((i) => i.kind === "missing_graph"), false);

    // Incremental SHA-256 cache: second build reparses 0 files; editing 1 file reparses only 1
    const g2 = buildOrUpdateTestGraph(cfg, { persist: true });
    assert.equal(g2.stats.reparsed, 0);
    writeFile(dir, "web/src/b.test.ts", `class FakeAuth implements AuthProvider {}\nit("ok", () => { expect(2).toBe(2); });\n`);
    const g3 = buildOrUpdateTestGraph(cfg, { persist: true });
    assert.equal(g3.stats.reparsed, 1);

    // Project scoped view for Rust test + prod files
    const proj = projectTestGraph(g3, [
      "crates/core/tests/flow_contract.rs",
      "crates/core/src/auth.rs",
      "web/src/a.test.ts",
      "web/src/auth.ts",
      "py/tests/test_repo.py",
    ]);

    const rustFile = proj.test_files.find((f) => f.file === "crates/core/tests/flow_contract.rs");
    assert.equal(rustFile.largest_local_helper.name, "local_harness");
    assert.equal(rustFile.largest_local_helper.loc >= 20, true);
    // External crate `external_crate::http` filtered out; only internal prod modules remain
    assert.deepEqual(rustFile.tested_modules, ["core::auth", "core::notify", "core::store"]);
    // Cross-crate `crates/other/src/io.rs::accept` must NOT pollute subject_files
    assert.equal(rustFile.subject_files.some((s) => s.file.startsWith("crates/other/")), false);

    // Trait-impl method `verify_token` on MockA must NOT steal prod edge from `core::auth::verify_token`
    const mega = rustFile.tests.find((t) => t.name === "mega_multi_module_test");
    assert.equal(mega.prod_calls.includes("verify_token"), true);
    assert.equal(mega.local_helpers_used.some((h) => h.name === "local_harness"), true);
    assert.equal(mega.shared_helpers_used.includes("crates/test_utils/src/net.rs::shared_net_fixture"), true);

    // Multi-module test flagged
    assert.equal(proj.multi_module_tests.some((m) => m.name === "mega_multi_module_test" && m.prod_modules.length === 3), true);

    // Duplicate interface mocks caught across Rust (same-file Policy + cross-file Clock), TS (AuthProvider), Python (BaseRepo),
    // while stdlib Default / Error / TestCase are skipped
    const dupIfaces = new Map(proj.duplicate_interface_mocks.map((d) => [d.interface, d]));
    assert.equal(dupIfaces.get("Policy")?.count, 2);
    assert.equal(dupIfaces.get("Clock")?.count, 2);
    assert.equal(dupIfaces.get("AuthProvider")?.count, 2);
    assert.equal(dupIfaces.get("BaseRepo")?.count, 2);
    assert.equal(dupIfaces.has("Default"), false);
    assert.equal(dupIfaces.has("Error"), false);
    assert.equal(dupIfaces.has("TestCase"), false);

    // Overlapping tests, zero-assertion test, and uncalled public prod symbols detected
    assert.equal(
      proj.overlapping_tests.some((o) => o.tests.some((t) => t.name === "overlapping_a") && o.tests.some((t) => t.name === "overlapping_b")),
      true,
    );
    assert.equal(proj.zero_assertion_tests.some((z) => z.name === "overlapping_b"), true);
    assert.equal(proj.uncalled_prod_symbols.some((u) => u.file === "crates/core/src/auth.rs" && u.name === "unused_export"), true);
    assert.equal(proj.uncalled_prod_symbols.some((u) => u.file === "web/src/auth.ts" && u.name === "neverTested"), true);
  });
});

test("handles Go monorepo manifests, test helper packages, generated mocks, TestMain, and 1-hop assertion helpers", () => {
  withTempRepo((dir) => {
    // Separate Go modules under cli/ and services/api/ plus nested TS monorepo app
    writeFile(dir, "cli/go.mod", "module example.com/cli\n");
    writeFile(dir, "services/api/go.mod", "module example.com/api\n");
    writeFile(dir, "services/console/ui/package.json", JSON.stringify({ name: "ui" }));

    // Go test-library package (imports "testing", NOT *_test.go) -> classified as test_helper, never prod
    writeFile(
      dir,
      "services/api/internal/db/dbtest/factories.go",
      `package dbtest\nimport "testing"\nfunc NewPool(t *testing.T) {}\n`,
    );

    // Real Go prod files in distinct internal packages + package main CLI entrypoint
    writeFile(
      dir,
      "services/api/internal/checks/report.go",
      `package checks\nfunc ReportRun() {}\n`,
    );
    writeFile(
      dir,
      "services/api/internal/provider/errors.go",
      `package provider\nfunc Error() string { return "" }\n`,
    );
    writeFile(
      dir,
      "cli/cmd/tool/main.go",
      [
        "package main",
        "func runTool() {}",
        "func newUncalledSubcommand() {",
        "  a := 1",
        "  b := 2",
        "  c := 3",
        "  d := 4",
        "  e := 5",
        "  f := 6",
        "  g := 7",
        "  h := 8",
        "  _ = a + b + c + d + e + f + g + h",
        "}",
      ].join("\n"),
    );

    // Go 0-test helper/fixture file + generated mockery files duplicated across two modules
    writeFile(
      dir,
      "services/api/internal/checks/fixtures_test.go",
      `package checks\nimport "testing"\ntype reportingForge struct{}\nvar _ provider.Provider = (*reportingForge)(nil)\nfunc assertCheck(t *testing.T, ok bool) {\n  if !ok {\n    t.Errorf("bad")\n  }\n}\n`,
    );
    writeFile(
      dir,
      "services/api/internal/scheduling/sched_test.go",
      `package scheduling\nimport "testing"\ntype fixtureProvider struct{}\nvar _ provider.Provider = fixtureProvider{}\nfunc TestSched(t *testing.T) { t.Errorf("x") }\n`,
    );
    const mockeryFile = [
      "// Code generated by mockery; DO NOT EDIT.",
      "package svc",
      "// mockRunHandler is an autogenerated mock type for the RunHandler type",
      "type mockRunHandler struct {",
      "  mock.Mock",
      "}",
      "func (m *mockRunHandler) EXPECT() {}",
    ].join("\n");
    writeFile(dir, "cli/cmd/tool/mock_run_handler_test.go", mockeryFile);
    writeFile(dir, "services/api/internal/checks/mock_run_handler_test.go", mockeryFile);

    // Go test file using TestMain (skipped), 1-hop assertion helper assertCheck, dbtest.NewPool, and .Error()
    writeFile(
      dir,
      "services/api/internal/checks/report_test.go",
      [
        "package checks",
        `import (`,
        `  "testing"`,
        `  "example.com/api/internal/db/dbtest"`,
        `)`,
        "func TestMain(m *testing.M) { m.Run() }",
        "func TestReportDelegatesAssertions(t *testing.T) {",
        "  dbtest.NewPool(t)",
        "  ReportRun()",
        "  assertCheck(t, true)",
        "}",
      ].join("\n"),
    );
    writeFile(
      dir,
      "cli/cmd/tool/main_test.go",
      `package main\nimport "testing"\nfunc TestTool(t *testing.T) {\n  runTool()\n  _ = err.Error()\n  if false { t.Fatal("no") }\n}\n`,
    );

    // Nested TS monorepo files preserve directory module keys (not collapsed to "services/console")
    writeFile(dir, "services/console/ui/src/app/App.tsx", "export function App() { return null; }\n");
    writeFile(dir, "services/console/ui/src/components/Badge.tsx", "export function Badge() { return null; }\n");
    writeFile(
      dir,
      "services/console/ui/src/components/Badge.test.tsx",
      `import { Badge } from "./Badge";\nit("renders", () => { expect(Badge()).toBeNull(); });\n`,
    );

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });
    const g = fp.test_graph;

    // 1. Go dbtest + 0-test fixtures/mockery files classified as test_helper, never prod
    assert.equal(fp.test_helper_file_count, 4);
    // 2. Generated mockery methods (EXPECT) must NOT flood redeclared_helpers
    assert.equal(fp.redeclared_helpers.some((r) => r.symbol === "EXPECT"), false);
    // 3. Go duplicate interface mocks caught for both `var _ Provider = ...` and mockery `RunHandler`
    const dups = new Map(g.duplicate_interface_mocks.map((d) => [d.interface, d]));
    assert.equal(dups.get("Provider")?.count, 2);
    assert.equal(dups.get("RunHandler")?.count, 2);
    // 4. TestMain excluded and 1-hop helper assertCheck counts assertions -> 0 zero_assertion_tests
    assert.deepEqual(g.zero_assertion_tests, []);
    // 5. dbtest resolves into shared_helpers_used, NOT subject_files; module key keeps full Go package dir
    const checksNode = g.test_files.find((f) => f.file === "services/api/internal/checks/report_test.go");
    assert.deepEqual(checksNode.tested_modules, ["services/api/internal/checks"]);
    assert.equal(checksNode.subject_files.some((s) => s.file.includes("dbtest")), false);
    assert.equal(
      checksNode.tests[0].shared_helpers_used.includes("services/api/internal/db/dbtest/factories.go::NewPool"),
      true,
    );
    assert.equal(checksNode.tests[0].assertions >= 1, true);
    // 6. cli/ isolated from services/api/ via go.mod manifest root (err.Error() does not hit provider/errors.go)
    const cliNode = g.test_files.find((f) => f.file === "cli/cmd/tool/main_test.go");
    assert.equal(cliNode.subject_files.some((s) => s.file.startsWith("services/api/")), false);
    // 7. Package-main unexported non-trivial command surfaced in uncalled_prod_symbols
    assert.equal(
      g.uncalled_prod_symbols.some((u) => u.file === "cli/cmd/tool/main.go" && u.name === "newUncalledSubcommand"),
      true,
    );
    // 8. Nested TS module key preserves full directory path instead of collapsing to "services/console"
    const tsNode = g.test_files.find((f) => f.file === "services/console/ui/src/components/Badge.test.tsx");
    assert.deepEqual(tsNode.tested_modules, ["services/console/ui/src/components"]);
  });
});
