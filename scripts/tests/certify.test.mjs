import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { globMatch, loadConfig } from "../../skills/certify/scripts/certify_cli/core/config.mjs";
import { annotateSignal } from "../../skills/certify/scripts/certify_cli/core/graph_store.mjs";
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
    assert.equal(fp.test_graph.schema, 11);
    assert.deepEqual(fp.test_graph.leads.isolation_and_doubles.resource_exposures, []);
    assert.deepEqual(fp.test_graph.leads.fixtures_and_scope.table_driven_candidates, []);
  });
});

test("captures comment-safe 13-language TOUCHES_RESOURCE edges, fixture redeclaration, module doubles, and verification/scope leads", () => {
  withTempRepo((dir) => {
    // 1. Resource exposures across language families (comment-safe, :0 ephemeral port excluded, Go t.Setenv excluded)
    writeFile(
      dir,
      "src/lib.rs",
      `pub fn ok() -> bool { true }\n#[cfg(test)]\nmod tests {\n  // std::thread::sleep(Duration::from_millis(99));\n  #[test]\n  fn a() {\n    let _ = "127.0.0.1:0";\n    std::thread::sleep(std::time::Duration::from_millis(5));\n    std::env::set_var("K", "V");\n    assert!(ok());\n  }\n}\n`,
    );
    writeFile(
      dir,
      "src/app.test.ts",
      `/* setTimeout(() => {}, 10); */\ntest("a", () => { process.env.API_KEY = "x"; const u = "http://localhost:8080/api"; const p = "/tmp/shared.db"; setTimeout(() => {}, 10); Math.random(); Date.now(); expect(u).toContain("8080"); });\n`,
    );
    writeFile(
      dir,
      "pkg/net_test.go",
      `package pkg\nfunc TestNet(t *testing.T) { t.Setenv("SAFE", "1"); os.Setenv("LEAK", "1"); time.Sleep(5); _ = time.Now(); _ = rand.Intn(5); if false { t.Fatal("x") } }\n`,
    );
    writeFile(
      dir,
      "tests/test_clock.py",
      `# time.sleep(1)\ndef test_clock():\n    time.sleep(0.1)\n    os.environ["X"] = "1"\n    assert datetime.now() is not None\n`,
    );
    writeFile(
      dir,
      "src/test/java/OrderTest.java",
      `class OrderTest {\n  @Test\n  void checks() {\n    Thread.sleep(5);\n    System.setProperty("a", "b");\n    assertEquals(1, 1);\n  }\n}\n`,
    );
    writeFile(
      dir,
      "MyApp.Tests/AuthTests.cs",
      `class AuthTests {\n  [Fact]\n  void Checks() {\n    Task.Delay(5);\n    var x = DateTime.UtcNow;\n    Assert.NotNull(x);\n  }\n}\n`,
    );
    writeFile(
      dir,
      "spec/user_spec.rb",
      `it "waits" do\n  sleep(1)\n  ENV["FOO"] = "bar"\n  expect(true).to eq(true)\nend\n`,
    );
    writeFile(
      dir,
      "src/calc.zig",
      `pub fn f() void {}\ntest "sleeps" {\n  std.time.sleep(10);\n  try std.testing.expect(true);\n}\n`,
    );

    // 2. Shared scaffolding + exact redeclaration + 4 small tests hitting identical prod symbol -> table_driven_candidates
    writeFile(dir, "src/validator.rs", "pub fn validate_key(k: &str) -> bool { !k.is_empty() }\n");
    writeFile(dir, "tests/common/helpers.rs", "pub async fn boot_cluster() {}\npub struct TestCluster;\n");
    writeFile(
      dir,
      "tests/dup_cluster_test.rs",
      [
        "use crate::validator;",
        "async fn boot_cluster() {}",
        "#[test] fn rejects_empty_key() { assert!(!validate_key(\"\")); }",
        "#[test] fn rejects_long_key() { assert!(!validate_key(\"x\")); }",
        "#[test] fn rejects_bad_chars() { assert!(!validate_key(\"!\")); }",
        "#[test] fn rejects_uppercase() { assert!(!validate_key(\"A\")); }",
      ].join("\n"),
    );

    // 3. Long test span (Java, string-safe) + repeated module doubles + interaction-heavy TS file
    const javaBody = Array.from({ length: 122 }, (_, i) => `    int v${i} = ${i};`).join("\n");
    writeFile(
      dir,
      "src/test/java/BigWorkflowTest.java",
      `class BigWorkflowTest {\n  @Test\n  void giantFlow() {\n    String s = "not a } brace";\n${javaBody}\n    assertEquals(1, 1);\n  }\n}\n`,
    );
    for (const n of ["A", "B", "C"]) {
      const extra =
        n === "A"
          ? 'vi.mock("@/x", () => ({}));\nvi.mock("@/y", () => ({}));\nvi.mock("@/z", () => ({}));\n'
          : "";
      const body =
        n === "A"
          ? `it("calls spy", () => { expect(fn).toHaveBeenCalled(); expect(fn).toHaveBeenCalledWith(1); expect(fn).toHaveBeenCalledTimes(1); });`
          : `it("ok", () => { expect(1).toBe(1); });`;
      writeFile(dir, `ui/${n}.test.ts`, `vi.mock("@/api", () => ({}));\n${extra}${body}\n`);
    }

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });
    const leads = fp.test_graph.leads;

    const resByFile = new Map(leads.isolation_and_doubles.resource_exposures.map((r) => [r.file, r]));
    // Rust comment ignored, :0 ephemeral port ignored, real sleep + env caught at test-case granularity
    assert.deepEqual(resByFile.get("src/lib.rs"), {
      signal_key: "resource:src/lib.rs:a",
      test_id: "src/lib.rs::a",
      file: "src/lib.rs",
      name: "a",
      line: 5,
      language: "rust",
      sleep: 1,
      wall_clock: 0,
      unseeded_random: 0,
      env_mutation: 1,
      fixed_temp_path: 0,
      hardcoded_port: 0,
      total: 2,
    });
    // Go t.Setenv ignored, os.Setenv + sleep + clock + rand caught
    assert.equal(resByFile.get("pkg/net_test.go").env_mutation, 1);
    assert.equal(resByFile.get("pkg/net_test.go").sleep, 1);
    assert.equal(resByFile.get("pkg/net_test.go").wall_clock, 1);
    assert.equal(resByFile.get("pkg/net_test.go").unseeded_random, 1);
    // Python, Java, C#, Ruby, Zig all emit TOUCHES_RESOURCE leads
    assert.equal(resByFile.get("tests/test_clock.py").sleep, 1);
    assert.equal(resByFile.get("src/test/java/OrderTest.java").sleep, 1);
    assert.equal(resByFile.get("MyApp.Tests/AuthTests.cs").wall_clock, 1);
    assert.equal(resByFile.get("spec/user_spec.rb").env_mutation, 1);
    assert.equal(resByFile.get("src/calc.zig").sleep, 1);

    // Scaffolding inventory includes declared symbols and catches fixture redeclaration even when scoped
    const helperEntry = fp.existing_scaffolding.find((h) => h.file === "tests/common/helpers.rs");
    assert.deepEqual(helperEntry.symbols, ["TestCluster", "boot_cluster"]);
    const scopedFp = measureFootprint(cfg, { targets: ["tests/dup_cluster_test.rs"] });
    assert.equal(
      scopedFp.test_graph.leads.fixtures_and_scope.redeclared_fixtures.some(
        (r) => r.symbol === "boot_cluster" && r.in_shared_fixtures === true,
      ),
      true,
    );

    // Table-driven candidate caught by shared EXERCISES edge signature, and long Java test caught as size/sparse outlier
    assert.equal(
      leads.fixtures_and_scope.table_driven_candidates.some(
        (c) => c.file === "tests/dup_cluster_test.rs" && c.count === 4 && c.prod_calls.includes("validate_key"),
      ),
      true,
    );
    assert.equal(
      leads.fixtures_and_scope.size_outliers.some(
        (o) => o.file === "src/test/java/BigWorkflowTest.java" && o.name === "giantFlow",
      ),
      true,
    );

    // Repeated module doubles + per-test interaction-heavy verification ratio
    assert.equal(leads.isolation_and_doubles.repeated_module_doubles[0].target, "@/api");
    assert.equal(leads.isolation_and_doubles.repeated_module_doubles[0].count, 3);
    assert.equal(
      leads.verification.interaction_heavy_tests.some((t) => t.test_id === "ui/A.test.ts::calls spy" && t.interaction_ratio === 1),
      true,
    );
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
    writeFile(
      dir,
      "crates/core/src/auth.rs",
      [
        "pub fn verify_token() {}",
        "pub fn unused_export(token: &str) -> bool {",
        "  let trimmed = token.trim();",
        "  if trimmed.is_empty() {",
        "    return false;",
        "  }",
        "  let parts: Vec<&str> = trimmed.split('.').collect();",
        "  parts.len() == 3 && !parts[0].is_empty()",
        "}",
      ].join("\n"),
    );
    writeFile(dir, "crates/core/src/store.rs", "pub fn load_record() {}\n");
    writeFile(dir, "crates/core/src/notify.rs", "pub fn send_alert() {}\n");
    writeFile(dir, "crates/core/src/billing.rs", "pub fn record_charge() {}\n");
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
        "use core::billing;",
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
        "  billing::record_charge();",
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
      [
        "export function signIn() { return true; }",
        "export function neverTested(raw: string) {",
        "  const v = raw.trim();",
        "  if (!v) {",
        "    return false;",
        "  }",
        "  const parts = v.split(':');",
        "  return parts.length === 2;",
        "}",
      ].join("\n"),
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
    // Pure data fixture (control_flow < 3) recorded under fixtures.data_loc, not logic_loc
    assert.equal(rustFile.fixtures.data_loc >= 20, true);
    assert.equal(rustFile.fixtures.logic_loc, 0);
    // External crate `external_crate::http` filtered out; only internal prod modules remain
    assert.deepEqual(rustFile.exercises.modules, ["core::auth", "core::billing", "core::notify", "core::store"]);
    // Cross-crate `crates/other/src/io.rs::accept` must NOT pollute exercises.files
    assert.equal(rustFile.exercises.files.some((s) => s.file.startsWith("crates/other/")), false);

    // Trait-impl method `verify_token` on MockA must NOT steal prod edge from `core::auth::verify_token`
    assert.equal(rustFile.test_ids.includes("crates/core/tests/flow_contract.rs::mega_multi_module_test"), true);
    const mega = proj.tests.find((t) => t.id === "crates/core/tests/flow_contract.rs::mega_multi_module_test");
    assert.equal(mega.exercises.calls.includes("verify_token"), true);
    assert.equal(mega.fixtures.local.some((h) => h.name === "local_harness"), true);
    assert.equal(mega.fixtures.shared.includes("crates/test_utils/src/net.rs::shared_net_fixture"), true);

    // Multi-module scope outlier flagged
    assert.equal(
      proj.leads.fixtures_and_scope.scope_outliers.some((m) => m.name === "mega_multi_module_test" && m.prod_modules.length === 4),
      true,
    );
    // Shared fixture fan-in tracked
    assert.equal(
      proj.leads.fixtures_and_scope.shared_fixture_fan_in.some((f) => f.fixture === "crates/test_utils/src/net.rs::shared_net_fixture"),
      true,
    );

    // Duplicate interface doubles caught across Rust (same-file Policy + cross-file Clock), TS (AuthProvider), Python (BaseRepo),
    // while stdlib Default / Error / TestCase are skipped
    const dupIfaces = new Map(proj.leads.isolation_and_doubles.duplicate_interface_doubles.map((d) => [d.interface, d]));
    assert.equal(dupIfaces.get("Policy")?.count, 2);
    assert.equal(dupIfaces.get("Clock")?.count, 2);
    assert.equal(dupIfaces.get("AuthProvider")?.count, 2);
    assert.equal(dupIfaces.get("BaseRepo")?.count, 2);
    assert.equal(dupIfaces.has("Default"), false);
    assert.equal(dupIfaces.has("Error"), false);
    assert.equal(dupIfaces.has("TestCase"), false);

    // Zero-verification test and uncalled public prod symbols detected
    assert.equal(proj.leads.verification.zero_verification_tests.some((z) => z.name === "overlapping_b"), true);
    assert.equal(proj.leads.reachability.uncalled_prod_symbols.some((u) => u.file === "crates/core/src/auth.rs" && u.name === "unused_export"), true);
    assert.equal(proj.leads.reachability.uncalled_prod_symbols.some((u) => u.file === "web/src/auth.ts" && u.name === "neverTested"), true);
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
      `package checks\nfunc ReportRun() { internalStep() }\nfunc internalStep() {\n  x := 1\n  y := 2\n  z := 3\n  w := 4\n  a := 5\n  b := 6\n  c := 7\n  _ = x + y + z + w + a + b + c\n}\n`,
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

    // Nested TS monorepo files: default object param `= {}`, generic call `fn<T>()`, and preserved directory module keys
    writeFile(dir, "services/console/ui/src/app/App.tsx", "export function App() { return null; }\n");
    writeFile(
      dir,
      "services/console/ui/src/components/Badge.tsx",
      "export function Badge<T>(opts: { label?: T } = {}) { return opts.label ?? null; }\n",
    );
    writeFile(
      dir,
      "services/console/ui/src/components/Badge.test.tsx",
      [
        `import { Badge } from "./Badge";`,
        `function makeBadgeProps(overrides: { label?: string } = {}) { return { label: "ok", ...overrides }; }`,
        `it("renders", () => { expect(Badge<string>(makeBadgeProps())).toBe("ok"); });`,
      ].join("\n"),
    );

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });
    const g = fp.test_graph;

    // 1. Go dbtest + 0-test fixtures/mockery files classified as test_helper, never prod
    assert.equal(fp.test_helper_file_count, 4);
    // 2. Generated mockery methods (EXPECT) must NOT flood redeclared_fixtures
    assert.equal(g.leads.fixtures_and_scope.redeclared_fixtures.some((r) => r.symbol === "EXPECT"), false);
    // 3. Go duplicate interface doubles caught for both `var _ Provider = ...` and mockery `RunHandler`
    const dups = new Map(g.leads.isolation_and_doubles.duplicate_interface_doubles.map((d) => [d.interface, d]));
    assert.equal(dups.get("Provider")?.count, 2);
    assert.equal(dups.get("RunHandler")?.count, 2);
    // 4. TestMain excluded and 1-hop helper assertCheck counts assertions -> 0 zero_verification_tests
    assert.deepEqual(g.leads.verification.zero_verification_tests, []);
    // 5. dbtest resolves into fixtures.shared on the Test node, NOT exercises.files; module key keeps full Go package dir
    const checksNode = g.test_files.find((f) => f.file === "services/api/internal/checks/report_test.go");
    const checksTest = g.tests.find((t) => t.id === checksNode.test_ids[0]);
    assert.deepEqual(checksNode.exercises.modules, ["services/api/internal/checks"]);
    assert.equal(checksNode.exercises.files.some((s) => s.file.includes("dbtest")), false);
    assert.equal(
      checksTest.fixtures.shared.includes("services/api/internal/db/dbtest/factories.go::NewPool"),
      true,
    );
    assert.equal(checksTest.verifications.total >= 1, true);
    // 6. CALLS_PROD 2-hop propagation marks `internalStep` reachable from `ReportRun`
    assert.equal(g.summary.edges.calls_prod >= 1, true);
    assert.equal(
      g.leads.reachability.uncalled_prod_symbols.some((u) => u.name === "internalStep"),
      false,
    );
    // 7. cli/ isolated from services/api/ via go.mod manifest root (err.Error() does not hit provider/errors.go)
    const cliNode = g.test_files.find((f) => f.file === "cli/cmd/tool/main_test.go");
    assert.equal(cliNode.exercises.files.some((s) => s.file.startsWith("services/api/")), false);
    // 8. Package-main unexported non-trivial command surfaced in uncalled_prod_symbols
    assert.equal(
      g.leads.reachability.uncalled_prod_symbols.some((u) => u.file === "cli/cmd/tool/main.go" && u.name === "newUncalledSubcommand"),
      true,
    );
    // 9. Nested TS module key preserves full directory path, `= {}` param does not truncate helper span, generic call `Badge<string>()` resolves
    const tsNode = g.test_files.find((f) => f.file === "services/console/ui/src/components/Badge.test.tsx");
    const tsTest = g.tests.find((t) => t.id === tsNode.test_ids[0]);
    assert.deepEqual(tsNode.exercises.modules, ["services/console/ui/src/components"]);
    assert.equal(tsTest.exercises.calls.includes("Badge"), true);
    assert.equal(tsTest.fixtures.local.some((h) => h.name === "makeBadgeProps"), true);
  });
});

test("separates data vs logic fixtures, stratifies baselines by (language, kind), and exempts loop-driven tests from linear size/LPA distortion", () => {
  withTempRepo((dir) => {
    writeFile(dir, "pkg/calc.go", "package pkg\nfunc Compute(x int) int { return x * 2 }\n");
    writeFile(
      dir,
      "pkg/untested.go",
      Array.from({ length: 18 }, (_, i) => (i === 0 ? "package pkg" : `func orphan_${i}(x int) int { return x + ${i} }`)).join("\n"),
    );

    // Table-driven Go test with 90 lines of cases + 1 loop assertion -> has_loop = true -> NOT flagged as size/sparse outlier
    const tableRows = Array.from({ length: 85 }, (_, i) => `    {in: ${i}, want: ${i * 2}},`).join("\n");
    writeFile(
      dir,
      "pkg/table_test.go",
      [
        "package pkg",
        'import "testing"',
        "func TestCompute_Table(t *testing.T) {",
        "  cases := []struct{ in, want int }{",
        tableRows,
        "  }",
        "  for _, tc := range cases {",
        "    if Compute(tc.in) != tc.want { t.Errorf(\"mismatch\") }",
        "  }",
        "}",
      ].join("\n"),
    );

    // File with a pure static data fixture (control_flow = 0) vs an executable logic fixture (control_flow >= 3) + unused dead fixture
    const dataBody = Array.from({ length: 70 }, (_, i) => `  v${i} := ${i}`).join("\n");
    const logicBody = [
      "  if a > 0 { _ = a }",
      "  for i := 0; i < 3; i++ { _ = i }",
      "  switch a { case 1: _ = 1 }",
      "  if a == 2 { _ = 2 }",
      ...Array.from({ length: 75 }, (_, i) => `  x${i} := ${i}`),
    ].join("\n");
    writeFile(
      dir,
      "pkg/fixtures_check_test.go",
      [
        "package pkg",
        'import "testing"',
        "func staticFixtureData() int {",
        dataBody,
        "  return v0",
        "}",
        "func executableLogicHarness(a int) int {",
        logicBody,
        "  return x0",
        "}",
        "func unusedDeadHelper() {",
        Array.from({ length: 20 }, (_, i) => `  u${i} := ${i}`).join("\n"),
        "  _ = u0",
        "}",
        "func TestUsesBoth(t *testing.T) {",
        "  _ = staticFixtureData()",
        "  _ = executableLogicHarness(1)",
        "  if Compute(1) != 2 { t.Errorf(\"bad\") }",
        "}",
      ].join("\n"),
    );

    const cfg = loadConfig(dir);
    const fp = measureFootprint(cfg, { scanAll: true });
    const g = fp.test_graph;

    // 1. Table-driven test marked has_loop=true and NOT misclassified as a sparse or linear size outlier
    const tableFile = g.test_files.find((f) => f.file === "pkg/table_test.go");
    const tableTest = g.tests.find((t) => t.id === tableFile.test_ids[0]);
    assert.equal(tableTest.has_loop, true);
    assert.equal(
      g.leads.verification.sparse_verification_outliers.some((o) => o.name === "TestCompute_Table"),
      false,
    );
    assert.equal(
      g.leads.fixtures_and_scope.size_outliers.some((o) => o.name === "TestCompute_Table"),
      false,
    );

    // 2. Data fixture vs logic fixture separated by pure grammar control-flow count
    const fixFile = g.test_files.find((f) => f.file === "pkg/fixtures_check_test.go");
    assert.equal(fixFile.fixtures.data_loc > 60, true);
    assert.equal(fixFile.fixtures.logic_loc > 70, true);
    assert.equal(
      g.leads.fixtures_and_scope.logic_fixture_outliers.some((o) => o.name === "executableLogicHarness"),
      true,
    );
    assert.equal(
      g.leads.fixtures_and_scope.logic_fixture_outliers.some((o) => o.name === "staticFixtureData"),
      false,
    );

    // 3. Unused local fixture detected
    assert.equal(
      g.leads.fixtures_and_scope.unused_local_fixtures.some((u) => u.name === "unusedDeadHelper"),
      true,
    );

    // 4. Untested prod file surfaced in reachability leads
    assert.equal(
      g.leads.reachability.untested_prod_files.some((u) => u.file === "pkg/untested.go"),
      true,
    );

    // 5. CLI human-readable footprint summary prints Graph (v11)
    const humanOut = execFileSync(CLI_BIN, ["footprint", "--all", "--root", dir], { encoding: "utf8" });
    assert.match(humanOut, /Graph \(v11\):/);
  });
});

test("prevents phantom cross-package/method edges, cross-language collisions, and false positives on const/callback tests", () => {
  withTempRepo((dir) => {
    writeFile(dir, "go.mod", "module example.com/app\n");
    writeFile(dir, "internal/sched/service.go", "package sched\ntype Service struct{}\nfunc New() *Service { return &Service{} }\nfunc (s *Service) Run() {}\n");
    writeFile(dir, "internal/sched/alloc.go", "package sched\nfunc allocate(n int) int { return n }\n");
    writeFile(dir, "internal/waitlist/handler.go", "package waitlist\nfunc Handler() {}\n");
    writeFile(dir, "internal/record/a.go", "package record\ntype A struct{}\n");
    writeFile(dir, "internal/record/b.go", "package record\ntype B struct{}\n");
    writeFile(
      dir,
      "internal/sched/alloc_test.go",
      [
        "package sched",
        'import ("testing"; "example.com/app/internal/record")',
        "func TestAlloc(t *testing.T) {",
        "  _ = record.A{}",
        "  _ = uuid.New()",
        "  _ = svc.Handler()",
        "  if allocate(1) != 1 { t.Fatal(\"bad\") }",
        "}",
      ].join("\n"),
    );
    // Go package-private *_test.go helper vs TS helper sharing the same name (must NOT collide cross-language or mark Go *_test.go as importable shared)
    writeFile(
      dir,
      "internal/dispatch/fixtures_test.go",
      [
        "package dispatch_test",
        "type flowFixture struct{}",
        "func (flowFixture) Run() { if true { _ = 1 } }",
        "var _ Provider = (*flowFixture)(nil)",
      ].join("\n"),
    );
    writeFile(dir, "ui/src/routes.ts", "export const routes = ['/a', '/b'];\nexport function parseLine(s: string) { return s.trim(); }\n");
    writeFile(
      dir,
      "ui/src/routes.test.ts",
      [
        'import { routes, parseLine } from "./routes";',
        "function flowFixture() { return {}; }",
        "const list = routes.slice();",
        'it("checks routes", () => { expect(list.length).toBe(2); });',
        'it("maps callback", () => { expect([" a "].map(parseLine)).toEqual(["a"]); });',
      ].join("\n"),
    );

    const fp = measureFootprint(loadConfig(dir), { scanAll: true });
    const g = fp.test_graph;

    // 1. uuid.New() does not hit sched/service.go::New; unimported waitlist::Handler is never hit; record/b.go is not falsely marked tested
    const allocNode = g.test_files.find((f) => f.file === "internal/sched/alloc_test.go");
    assert.equal(allocNode.exercises.modules.includes("internal/waitlist"), false);
    assert.equal(allocNode.exercises.files.some((s) => s.file === "internal/sched/service.go"), false);
    assert.equal(allocNode.exercises.files.some((s) => s.file === "internal/record/b.go"), false);

    // 2. Go flowFixture does not collide with TS flowFixture; Go *_test.go is excluded from importable existing_scaffolding
    assert.equal(g.leads.fixtures_and_scope.redeclared_fixtures.some((r) => r.symbol === "flowFixture"), false);
    assert.equal(fp.existing_scaffolding.some((h) => h.file === "internal/dispatch/fixtures_test.go"), false);

    // 3. Go `var _ Provider = (*flowFixture)(nil)` measures struct + method LOC (> 1), not just the 1-line `var _`
    const dispNode = buildOrUpdateTestGraph(loadConfig(dir)).files["internal/dispatch/fixtures_test.go"];
    assert.equal(dispNode.interface_doubles[0].loc >= 2, true);
    assert.equal(dispNode.interface_doubles[0].control_flow >= 1, true);

    // 4. TS `export const routes` and callback ref `.map(parseLine)` both resolve EXERCISES -> 0 zero_exercise_tests
    assert.equal(
      g.leads.reachability.zero_exercise_tests.some((z) => z.file === "ui/src/routes.test.ts"),
      false,
    );

    // 5. Hash-pinned signal annotations suppress reviewed benign signals and auto-invalidate on file edit
    writeFile(
      dir,
      "ui/src/clock.test.ts",
      'import { parseLine } from "./routes";\nit("uses clock fixture", () => { const t = Date.now(); expect(parseLine("x")).toBe("x"); void t; });\n',
    );
    const beforeAnn = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "--all", "--save-graph", "--root", dir, "--json"], { encoding: "utf8" }),
    );
    const resSignal = beforeAnn.test_graph.leads.isolation_and_doubles.resource_exposures.find((r) => r.file === "ui/src/clock.test.ts");
    assert.equal(resSignal.signal_key, "resource:ui/src/clock.test.ts:uses clock fixture");

    const auditPayload = writeFile(
      dir,
      "audit-out.json",
      JSON.stringify({
        findings: [],
        dismissed_signals: [
          {
            signal_key: resSignal.signal_key,
            files: ["ui/src/clock.test.ts"],
            verdict: "benign",
            note: "Fixture timestamp only",
          },
        ],
      }),
    );
    const ledgerRes = JSON.parse(
      execFileSync(CLI_BIN, ["ledger", "add", auditPayload, "--root", dir, "--json"], { encoding: "utf8" }),
    );
    assert.equal(ledgerRes.annotated_signals.length, 1);
    assert.equal(ledgerRes.annotated_signals[0].key, "resource:ui/src/clock.test.ts:uses clock fixture");
    const afterAnn = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "--all", "--root", dir, "--json"], { encoding: "utf8" }),
    );
    assert.equal(afterAnn.test_graph.leads.isolation_and_doubles.resource_exposures.some((r) => r.file === "ui/src/clock.test.ts"), false);
    assert.equal(afterAnn.test_graph.summary.annotated_benign, 1);

    // Editing the pinned file invalidates its hash and automatically re-surfaces the signal
    writeFile(
      dir,
      "ui/src/clock.test.ts",
      'import { parseLine } from "./routes";\nit("uses clock fixture 2", () => { const t = Date.now(); expect(parseLine("y")).toBe("y"); void t; });\n',
    );
    const afterEdit = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "--all", "--root", dir, "--json"], { encoding: "utf8" }),
    );
    assert.equal(afterEdit.test_graph.leads.isolation_and_doubles.resource_exposures.some((r) => r.file === "ui/src/clock.test.ts"), true);
    assert.equal(afterEdit.test_graph.summary.annotated_benign, 0);

    // 6. *Fixtures.ts is classified as test_helper (not prod), and TS unexported local functions do not collide across sibling test files
    writeFile(dir, "ui/src/agents/testFixtures.ts", "export function makeAgent() { return { id: 'a1' }; }\n");
    writeFile(
      dir,
      "ui/src/agents/AgentA.test.tsx",
      'import { makeAgent } from "./testFixtures";\nfunction queue() { return makeAgent(); }\nit("a", () => { expect(queue().id).toBe("a1"); });\n',
    );
    writeFile(
      dir,
      "ui/src/agents/AgentB.test.tsx",
      'import { makeAgent } from "./testFixtures";\nfunction other() { return makeAgent(); }\nit("b", () => { const q = other(); expect(q.id).toBe("a1"); });\n',
    );
    const fixFp = measureFootprint(loadConfig(dir), { scanAll: true });
    assert.equal(fixFp.existing_scaffolding.some((h) => h.file === "ui/src/agents/testFixtures.ts"), true);
    assert.equal(
      fixFp.test_graph.leads.fixtures_and_scope.shared_fixture_fan_in.some((f) => f.fixture.includes("AgentA.test.tsx::queue")),
      false,
    );

    // 7. --has-coverage omits redundant static untested/uncalled reachability leads while keeping the full unsharded graph
    const covMode = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "--all", "--has-coverage", "--root", dir, "--json"], { encoding: "utf8" }),
    );
    assert.deepEqual(covMode.test_graph.leads.reachability.untested_prod_files, []);
    assert.deepEqual(covMode.test_graph.leads.reachability.uncalled_prod_symbols, []);
    assert.equal(covMode.test_graph.audit_shards, undefined);
  });
});

test("detects unreset shared state, unpaired env/timer mutations, per-test interaction-only weak cases, and DOUBLES x IMPORTS reachability", () => {
  withTempRepo((dir) => {
    writeFile(dir, "ui/package.json", '{"name":"ui"}\n');
    writeFile(dir, "go.mod", "module example.com/demo\n");
    writeFile(dir, "ui/src/api/client.ts", "export const transport = {};\n");
    writeFile(dir, "ui/src/api/service.ts", 'import { transport } from "@/api/client";\nexport function fetchItem() { return transport; }\n');
    writeFile(dir, "ui/src/context/AuthContext.tsx", "export function useAuth() { return { user: 'a' }; }\n");
    writeFile(dir, "ui/src/components/Button.tsx", "export function Button() { return null; }\n");
    writeFile(dir, "ui/src/components/NavList.tsx", 'import { useNavigate } from "react-router-dom";\nexport function NavList() { return useNavigate(); }\n');
    writeFile(
      dir,
      "ui/src/components/index.ts",
      'export { Button } from "@/components/Button";\nexport { NavList } from "@/components/NavList";\n',
    );
    writeFile(
      dir,
      "ui/src/PageA.tsx",
      'import { useParams } from "react-router-dom";\nimport { Button } from "@/components";\nimport { fetchItem } from "@/api/service";\nexport default function PageA() { void useParams(); void Button(); return fetchItem(); }\n',
    );
    writeFile(
      dir,
      "ui/src/PageB.tsx",
      'import { useNavigate } from "react-router-dom";\nexport default function PageB() { const nav = useNavigate(); return nav; }\n',
    );

    // PageA.test.tsx:
    //  - 2 hoisted mocks, 0 beforeEach -> unreset_shared_state (no_reset_hook)
    //  - fake timers without afterEach/finally -> unpaired_env_mutations (unpaired_fake_timers)
    //  - vi.stubGlobal without unstubAllGlobals -> unpaired_env_mutations (unrestored_global_stub)
    //  - mocks @/context/AuthContext (never imported in PageA closure) -> unreached_doubles
    //  - partially mocks react-router-dom::useNavigate (PageA only imports useParams) -> unreached_doubles
    //  - mocks @/api/client (reached transitively via PageA -> service -> client) -> sut_reaches: true
    //  - one >=12 LOC interaction-only test case -> weak_test_cases
    writeFile(
      dir,
      "ui/src/PageA.test.tsx",
      [
        'import { describe, expect, it, vi } from "vitest";',
        'const { save, remove } = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }));',
        'vi.mock("@/api/client", () => ({ transport: {} }));',
        'vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({}) }));',
        'vi.mock("react-router-dom", async () => {',
        '  const actual = await vi.importActual("react-router-dom");',
        '  return { ...actual, useNavigate: () => vi.fn() };',
        '});',
        'import PageA from "@/PageA";',
        'describe("PageA", () => {',
        '  it("only checks spy interaction on mutation", async () => {',
        '    vi.useFakeTimers();',
        '    vi.stubGlobal("ResizeObserver", class {});',
        '    const x = PageA();',
        '    save(x);',
        '    const a = 1;',
        '    const b = 2;',
        '    const c = a + b;',
        '    void c;',
        '    vi.useRealTimers();',
        '    expect(save).toHaveBeenCalledWith(x);',
        '  });',
        '  it("reads state", () => {',
        '    remove();',
        '    expect(PageA()).toBeTruthy();',
        '  });',
        '});',
      ].join("\n") + "\n",
    );

    // PageB.test.tsx:
    //  - partial mock reset (resets alpha, forgets beta) -> unreset_shared_state (partial_reset)
    //  - properly paired fake timers in afterEach -> NO unpaired_fake_timers
    //  - partially mocks react-router-dom::useNavigate AND PageB imports useNavigate -> sut_reaches: true (NOT unreached!)
    writeFile(
      dir,
      "ui/src/PageB.test.tsx",
      [
        'import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";',
        'const { alpha, beta } = vi.hoisted(() => ({ alpha: vi.fn(), beta: vi.fn() }));',
        'vi.mock("react-router-dom", async () => {',
        '  const actual = await vi.importActual("react-router-dom");',
        '  return { ...actual, useNavigate: () => alpha };',
        '});',
        'import PageB from "@/PageB";',
        'describe("PageB", () => {',
        '  beforeEach(() => {',
        '    alpha.mockReset();',
        '  });',
        '  afterEach(() => {',
        '    vi.useRealTimers();',
        '  });',
        '  it("one", () => { vi.useFakeTimers(); alpha(); expect(PageB()).toBeTruthy(); });',
        '  it("two", () => { beta(); expect(PageB()).toBeTruthy(); });',
        '});',
      ].join("\n") + "\n",
    );

    // Go: t.Setenv auto-restores (NOT flagged); os.Setenv without defer/t.Cleanup IS flagged
    writeFile(dir, "pkg/env.go", "package pkg\nfunc Read() string { return \"x\" }\n");
    writeFile(
      dir,
      "pkg/env_clean_test.go",
      'package pkg\nimport "testing"\nfunc TestClean(t *testing.T) { t.Setenv("K", "1"); if Read() == "" { t.Fatal("empty") } }\n',
    );
    writeFile(
      dir,
      "pkg/env_dirty_test.go",
      'package pkg\nimport ("os"; "testing")\nfunc TestDirty(t *testing.T) { _ = os.Setenv("K", "1"); if Read() == "" { t.Fatal("empty") } }\n',
    );

    const fp = measureFootprint(loadConfig(dir), { scanAll: true });
    const iso = fp.test_graph.leads.isolation_and_doubles;
    const ver = fp.test_graph.leads.verification;

    // 1. unreset_shared_state: PageA (no_reset_hook) & PageB (partial_reset missing beta) with coupled test IDs
    const pageAState = iso.unreset_shared_state.find((x) => x.file === "ui/src/PageA.test.tsx");
    assert.equal(pageAState?.reason, "no_reset_hook");
    assert.equal(pageAState?.coupled_tests.some((c) => c.test_id === "ui/src/PageA.test.tsx::only checks spy interaction on mutation"), true);
    const pageBState = iso.unreset_shared_state.find((x) => x.file === "ui/src/PageB.test.tsx");
    assert.equal(pageBState?.reason, "partial_reset");
    assert.deepEqual(pageBState?.unreset_handles.map((h) => h.name), ["beta"]);

    // 2. unpaired_env_mutations attributed to exact Test node: PageA flagged, PageB clean, Go dirty flagged, Go t.Setenv clean
    assert.equal(
      iso.unpaired_env_mutations.some(
        (x) => x.test_id === "ui/src/PageA.test.tsx::only checks spy interaction on mutation" && x.kind === "unpaired_fake_timers",
      ),
      true,
    );
    assert.equal(
      iso.unpaired_env_mutations.some(
        (x) => x.test_id === "ui/src/PageA.test.tsx::only checks spy interaction on mutation" && x.kind === "unrestored_global_stub",
      ),
      true,
    );
    assert.equal(iso.unpaired_env_mutations.some((x) => x.file === "ui/src/PageB.test.tsx"), false);
    assert.equal(
      iso.unpaired_env_mutations.some((x) => x.test_id === "pkg/env_dirty_test.go::TestDirty" && x.kind === "unrestored_env_mutation"),
      true,
    );
    assert.equal(iso.unpaired_env_mutations.some((x) => x.file === "pkg/env_clean_test.go"), false);

    // 3. interaction_heavy_tests: per-test scoring catches PageA's first test individually without file averaging
    assert.equal(
      ver.interaction_heavy_tests.some(
        (x) => x.test_id === "ui/src/PageA.test.tsx::only checks spy interaction on mutation" && x.kind === "interaction_only",
      ),
      true,
    );
    assert.equal(
      ver.interaction_heavy_tests.some((x) => x.test_id === "ui/src/PageA.test.tsx::reads state"),
      false,
    );

    // 4. unreached_doubles + target_reachability + per-test doubles_used & file reference test_ids
    assert.equal(iso.unreached_doubles.some((x) => x.file === "ui/src/PageA.test.tsx" && x.target === "@/context/AuthContext"), true);
    assert.equal(
      iso.unreached_doubles.some((x) => x.file === "ui/src/PageA.test.tsx" && x.target === "react-router-dom" && x.symbols.includes("useNavigate")),
      true,
    );
    assert.equal(iso.unreached_doubles.some((x) => x.file === "ui/src/PageA.test.tsx" && x.target === "@/api/client"), false);
    assert.equal(iso.unreached_doubles.some((x) => x.file === "ui/src/PageB.test.tsx"), false);
    const pageBReport = fp.test_graph.test_files.find((f) => f.file === "ui/src/PageB.test.tsx");
    assert.deepEqual(pageBReport.test_ids, ["ui/src/PageB.test.tsx::one", "ui/src/PageB.test.tsx::two"]);
    const navReach = pageBReport.doubles.target_reachability.find((r) => r.target === "react-router-dom");
    assert.equal(navReach?.sut_reaches, true);
    assert.deepEqual(navReach?.reached_in, ["ui/src/PageB.tsx"]);
    const pageATest1 = fp.test_graph.tests.find((t) => t.id === "ui/src/PageA.test.tsx::only checks spy interaction on mutation");
    assert.equal(pageATest1.doubles_used.includes("save"), true);
    assert.equal(pageATest1.unpaired_env_mutations.length, 2);

    // 5. Large test file (> 45 tests) stays whole-scope (never sharded)
    const manyTests = Array.from({ length: 50 }, (_, i) => `it("case ${i}", () => { expect(${i}).toBe(${i}); });`).join("\n");
    writeFile(dir, "ui/src/Many.test.tsx", `import { expect, it } from "vitest";\n${manyTests}\n`);
    const manyFp = measureFootprint(loadConfig(dir), { targets: ["ui/src/Many.test.tsx"] });
    assert.equal(manyFp.test_graph.tests.length, 50);
    assert.equal(manyFp.test_graph.audit_shards, undefined);

    // 6. Parameterized it.each / test.each / it.for and multiline it() spans are indexed in test_graph.tests with has_loop=true
    writeFile(
      dir,
      "ui/src/Param.test.tsx",
      [
        'import { expect, it, test } from "vitest";',
        'it.each([',
        '  { name: "a", val: 1 },',
        '  { name: "b", val: 2 },',
        '])(',
        '  "handles $name case",',
        '  ({ val }) => {',
        '    expect(val).toBeGreaterThan(0);',
        '  },',
        ');',
        'test.for(["x", "y"])("for %s", (v) => { expect(v).toBeTruthy(); });',
        'it(',
        '  "multiline title",',
        '  () => { expect(true).toBe(true); },',
        ');',
      ].join("\n") + "\n",
    );
    const paramFp = measureFootprint(loadConfig(dir), { targets: ["ui/src/Param.test.tsx"] });
    assert.deepEqual(
      paramFp.test_graph.tests.map((t) => ({ name: t.name, has_loop: t.has_loop })),
      [
        { name: "handles $name case", has_loop: true },
        { name: "for %s", has_loop: true },
        { name: "multiline title", has_loop: false },
      ],
    );

    // 7. Runtime --coverage overlay attaches exact line/symbol coverage to Prod nodes & reachability leads (whole-scope, unsharded)
    writeFile(
      dir,
      "ui/src/Uncov.tsx",
      [
        "export function coveredFn() {",
        "  return 1;",
        "}",
        "export function deadFn(x: number) {",
        "  if (x > 0) return x;",
        "  return 0;",
        "}",
      ].join("\n") + "\n",
    );
    writeFile(
      dir,
      "ui/coverage/lcov.info",
      [
        "SF:src/PageB.tsx",
        "DA:1,1",
        "DA:2,1",
        "LF:2",
        "LH:2",
        "end_of_record",
        "SF:src/Uncov.tsx",
        "DA:1,1",
        "DA:2,1",
        "DA:4,0",
        "DA:5,0",
        "DA:6,0",
        "LF:5",
        "LH:2",
        "BRF:2",
        "BRH:0",
        "end_of_record",
      ].join("\n") + "\n",
    );
    const covOverlayOut = JSON.parse(
      execFileSync(
        CLI_BIN,
        ["footprint", "ui/src", "--coverage", "ui/coverage/lcov.info", "--root", dir, "--json"],
        { encoding: "utf8" },
      ),
    );
    const cg = covOverlayOut.test_graph;
    assert.equal(cg.coverage_overlay.files_matched, 2);
    assert.deepEqual(cg.leads.reachability.untested_prod_files, []);
    assert.deepEqual(cg.leads.reachability.uncalled_prod_symbols, []);
    const uncovFile = cg.leads.reachability.uncovered_prod_files.find((u) => u.file === "ui/src/Uncov.tsx");
    assert.equal(uncovFile?.line_pct, 40);
    assert.deepEqual(uncovFile?.uncovered_lines, ["4-6"]);
    assert.equal(
      cg.leads.reachability.uncovered_prod_symbols.some((s) => s.file === "ui/src/Uncov.tsx" && s.name === "deadFn"),
      true,
    );
    assert.equal(cg.audit_shards, undefined);

    // 8. clearAllMocks-only with *Once queues, conditional_test_logic, manual_unmount_chain, and mocked-child BFS stop
    writeFile(dir, "ui/src/api/clients.ts", "export const aClient = {}; export const bClient = {};\n");
    writeFile(dir, "ui/src/ChildWidget.tsx", 'import { bClient } from "@/api/clients"; export function ChildWidget() { return bClient; }\n');
    writeFile(
      dir,
      "ui/src/ParentView.tsx",
      'import { aClient } from "@/api/clients"; import { ChildWidget } from "@/ChildWidget"; export function ParentView() { return [aClient, ChildWidget()]; }\n',
    );
    writeFile(
      dir,
      "ui/src/ParentView.test.tsx",
      [
        'import { beforeEach, describe, expect, it, vi } from "vitest";',
        'const { loadA } = vi.hoisted(() => ({ loadA: vi.fn() }));',
        'vi.mock("@/api/clients", () => ({ aClient: { loadA }, bClient: { loadB: vi.fn() } }));',
        'vi.mock("@/ChildWidget", () => ({ ChildWidget: () => null }));',
        'import { ParentView } from "@/ParentView";',
        'describe("ParentView", () => {',
        '  beforeEach(() => { vi.clearAllMocks(); });',
        '  it("branches and unmounts mid-test", () => {',
        '    loadA.mockResolvedValueOnce(1);',
        '    const flag = Boolean(ParentView());',
        '    if (flag) { loadA(); }',
        '    const view = { unmount() {} };',
        '    view.unmount();',
        '    expect(flag).toBe(true);',
        '  });',
        '  it("second test", () => { expect(ParentView()).toBeTruthy(); });',
        '});',
      ].join("\n") + "\n",
    );
    const smellFp = measureFootprint(loadConfig(dir), { targets: ["ui/src"] });
    const sIso = smellFp.test_graph.leads.isolation_and_doubles;
    const sFix = smellFp.test_graph.leads.fixtures_and_scope;
    assert.equal(
      sIso.unreset_shared_state.some((x) => x.file === "ui/src/ParentView.test.tsx" && x.reason === "clear_only_with_once_queue"),
      true,
    );
    assert.equal(
      sIso.unreached_doubles.some(
        (x) => x.file === "ui/src/ParentView.test.tsx" && x.target === "@/api/clients" && x.symbols.includes("bClient"),
      ),
      true,
    );
    assert.equal(
      sFix.conditional_test_logic.some((x) => x.test_id === "ui/src/ParentView.test.tsx::branches and unmounts mid-test"),
      true,
    );
    assert.equal(
      sFix.chained_test_scenarios.some((x) => x.test_id === "ui/src/ParentView.test.tsx::branches and unmounts mid-test"),
      true,
    );
  });
});

test("handles Rust char literals, absolute inline lines, crate/super imports, impl methods, Go aliases/Load, and Rust/Go hygiene", () => {
  withTempRepo((dir) => {
    writeFile(dir, "crates/svc/Cargo.toml", '[package]\nname = "svc"\nversion = "0.1.0"\n');
    writeFile(
      dir,
      "crates/svc/src/helper.rs",
      `pub fn normalize_key(s: &str) -> String { s.trim().to_owned() }\n`,
    );
    writeFile(
      dir,
      "crates/svc/src/wire.rs",
      [
        `use crate::helper::normalize_key;`,
        `pub const QUOTE_BYTE: u8 = b'"';`,
        `pub fn encode_seg(s: &str) -> String { normalize_key(s) }`,
        `pub struct Guard;`,
        `#[cfg(test)]`,
        `mod tests {`,
        `  use super::*;`,
        `  use std::sync::Mutex;`,
        `  static SHARED: Mutex<u32> = Mutex::new(0);`,
        `  impl Drop for Guard {`,
        `    fn drop(&mut self) {}`,
        `  }`,
        `  #[test]`,
        `  fn encodes_and_skips_if_let() {`,
        `    *SHARED.lock().unwrap() += 1;`,
        `    let res = Some(encode_seg("ok"));`,
        `    if let Some(v) = res {`,
        `      assert_eq!(v, "ok");`,
        `    }`,
        `  }`,
        `  #[test]`,
        `  fn mutates_shared_and_env() {`,
        `    *SHARED.lock().unwrap() += 2;`,
        `    std::env::set_var("LEAK_RUST", "1");`,
        `    assert_eq!(encode_seg("hi"), "hi");`,
        `  }`,
        `}`,
      ].join("\n") + "\n",
    );

    writeFile(dir, "services/svc/go.mod", "module github.com/acme/svc\n\ngo 1.23\n");
    writeFile(dir, "services/svc/internal/cfg/cfg.go", "package cfg\nfunc Load() int { return 42 }\n");
    writeFile(
      dir,
      "services/svc/internal/cfg/cfg_test.go",
      [
        "package cfg",
        'import ("os"; "testing")',
        "func TestLoadWithCleanup(t *testing.T) {",
        '  os.Setenv("A", "1")',
        '  t.Cleanup(func() { os.Unsetenv("A") })',
        '  if Load() != 42 { t.Fatal("bad") }',
        "}",
        "func TestLoadUnpairedEnvAndBranch(t *testing.T) {",
        '  os.Setenv("B", "2")',
        "  v := Load()",
        "  if v > 0 {",
        "    v += 1",
        "  }",
        '  if v != 43 { t.Fatal("bad") }',
        "}",
      ].join("\n") + "\n",
    );
    writeFile(dir, "services/svc/internal/auth/session/session.go", "package session\nfunc LoadClaimData() bool { return true }\n");
    writeFile(
      dir,
      "services/svc/internal/auth/claims_test.go",
      [
        "package auth_test",
        "import (",
        '  "testing"',
        '  identity "github.com/acme/svc/internal/auth/session"',
        ")",
        "func TestAliasedImport(t *testing.T) {",
        '  if !identity.LoadClaimData() { t.Fatal("bad") }',
        "}",
      ].join("\n") + "\n",
    );

    const fp = measureFootprint(loadConfig(dir), { scanAll: true });
    const tg = fp.test_graph;

    const wireTest = tg.tests.find((t) => t.id === "crates/svc/src/wire.rs::encodes_and_skips_if_let");
    assert.ok(wireTest);
    assert.equal(wireTest.line, 13);
    assert.equal(wireTest.exercises.calls.includes("encode_seg"), true);

    assert.equal(
      tg.leads.fixtures_and_scope.redeclared_fixtures.some((r) => r.symbol === "drop"),
      false,
    );

    assert.equal(
      tg.leads.fixtures_and_scope.conditional_test_logic.some(
        (c) => c.test_id === "crates/svc/src/wire.rs::encodes_and_skips_if_let",
      ),
      true,
    );
    const rustShared = tg.leads.isolation_and_doubles.unreset_shared_state.find((x) => x.file === "crates/svc/src/wire.rs");
    assert.ok(rustShared);
    assert.equal(rustShared.coupled_tests.length, 2);
    assert.equal(
      tg.leads.isolation_and_doubles.unpaired_env_mutations.some(
        (e) => e.test_id === "crates/svc/src/wire.rs::mutates_shared_and_env",
      ),
      true,
    );

    const goLoadTest = tg.tests.find((t) => t.id === "services/svc/internal/cfg/cfg_test.go::TestLoadWithCleanup");
    assert.equal(goLoadTest.exercises.calls.includes("Load"), true);
    const goAliasTest = tg.tests.find((t) => t.id === "services/svc/internal/auth/claims_test.go::TestAliasedImport");
    assert.equal(goAliasTest.exercises.calls.includes("LoadClaimData"), true);

    assert.equal(
      tg.leads.isolation_and_doubles.unpaired_env_mutations.some(
        (e) => e.test_id === "services/svc/internal/cfg/cfg_test.go::TestLoadUnpairedEnvAndBranch",
      ),
      true,
    );
    assert.equal(
      tg.leads.isolation_and_doubles.unpaired_env_mutations.some(
        (e) => e.test_id === "services/svc/internal/cfg/cfg_test.go::TestLoadWithCleanup",
      ),
      false,
    );
    assert.equal(
      tg.leads.fixtures_and_scope.conditional_test_logic.some(
        (c) => c.test_id === "services/svc/internal/cfg/cfg_test.go::TestLoadUnpairedEnvAndBranch",
      ),
      true,
    );
    assert.equal(
      tg.leads.fixtures_and_scope.conditional_test_logic.some(
        (c) => c.test_id === "services/svc/internal/cfg/cfg_test.go::TestLoadWithCleanup",
      ),
      false,
    );

    // 6. Monorepo Go coverprofile with module-prefixed paths overlays onto `services/svc/...` prod files
    const goCovPath = writeFile(
      dir,
      "go-svc.cov",
      [
        "mode: set",
        "github.com/acme/svc/internal/cfg/cfg.go:2.1,2.25 1 1",
        "github.com/acme/svc/internal/auth/session/session.go:2.1,2.30 1 0",
      ].join("\n") + "\n",
    );
    const goCovFp = JSON.parse(
      execFileSync(CLI_BIN, ["footprint", "services/svc", "--coverage", goCovPath, "--root", dir, "--json"], {
        encoding: "utf8",
      }),
    );
    assert.equal(goCovFp.test_graph.coverage_overlay.files_matched, 2);
    assert.equal(goCovFp.test_graph.audit_shards, undefined);
    assert.equal(
      goCovFp.test_graph.leads.reachability.uncovered_prod_files.some(
        (u) => u.file === "services/svc/internal/auth/session/session.go",
      ),
      true,
    );
    const claimsFile = goCovFp.test_graph.test_files.find((tf) => tf.file === "services/svc/internal/auth/claims_test.go");
    assert.equal(
      claimsFile?.exercises.files.some(
        (ef) => ef.file === "services/svc/internal/auth/session/session.go" && ef.coverage?.line_pct === 0,
      ),
      true,
    );
  });
});

test("detects setup redeclaration, structural helper/test clones, BDD table-driven candidates, and unit-vs-integration overlap without sharding", () => {
  withTempRepo((dir) => {
    writeFile(dir, "crates/server/Cargo.toml", '[package]\nname = "server"\nversion = "0.1.0"\n');
    writeFile(dir, "ui/package.json", '{"name":"ui"}\n');

    // 1. Rust: prod module with inline unit tests + external integration tests exercising same symbols -> overlapping_prod_targets (unit_and_integration)
    writeFile(
      dir,
      "crates/server/src/lifecycle.rs",
      [
        "pub fn start_run(id: &str) -> bool { !id.is_empty() }",
        "pub fn cancel_run(id: &str) -> bool { !id.is_empty() }",
        "#[cfg(test)]",
        "mod tests {",
        "  use super::*;",
        "  #[test]",
        "  fn unit_starts_run() { assert!(start_run(\"r1\")); }",
        "  #[test]",
        "  fn unit_cancels_run() { assert!(cancel_run(\"r1\")); }",
        "}",
      ].join("\n") + "\n",
    );

    // 2. Rust: shared common/mod.rs::setup + duplicated local `setup()` AND differently-named cloned helper (`create_ready_run` vs `create_and_start_enactr_run`) + cross-file near-duplicate test
    writeFile(
      dir,
      "crates/server/tests/common/mod.rs",
      [
        "pub fn setup() -> String {",
        "  let db = init_pool();",
        "  let ws = seed_workspace(&db, \"default\");",
        "  let token = issue_token(&db, &ws);",
        "  format!(\"{ws}:{token}\")",
        "}",
      ].join("\n") + "\n",
    );
    writeFile(
      dir,
      "crates/server/tests/lifecycle_a.rs",
      [
        "use server::lifecycle::{start_run, cancel_run};",
        "fn setup() -> String {",
        "  let db = init_pool();",
        "  let ws = seed_workspace(&db, \"ws_a\");",
        "  let token = issue_token(&db, &ws);",
        "  format!(\"{ws}:{token}\")",
        "}",
        "fn create_ready_run(db: &str, ws: &str) -> String {",
        "  let flow = seed_flow(db, ws, \"deploy\");",
        "  let run = enqueue_run(db, &flow, \"manual\");",
        "  let leased = claim_lease(db, &run, \"agent-1\");",
        "  assert!(start_run(&leased));",
        "  leased",
        "}",
        "#[test]",
        "fn lifecycle_roundtrip_alpha() {",
        "  let env = setup();",
        "  let run = create_ready_run(&env, \"alpha\");",
        "  assert!(start_run(&run));",
        "  assert!(cancel_run(&run));",
        "  let status = fetch_run_status(&env, &run);",
        "  assert_eq!(status, \"cancelled\");",
        "}",
      ].join("\n") + "\n",
    );
    writeFile(
      dir,
      "crates/server/tests/lifecycle_b.rs",
      [
        "use server::lifecycle::{start_run, cancel_run};",
        "fn setup() -> String {",
        "  let db = init_pool();",
        "  let ws = seed_workspace(&db, \"ws_b\");",
        "  let token = issue_token(&db, &ws);",
        "  format!(\"{ws}:{token}\")",
        "}",
        "fn create_and_start_enactr_run(pool: &str, org: &str) -> String {",
        "  let flow = seed_flow(pool, org, \"build\");",
        "  let run = enqueue_run(pool, &flow, \"webhook\");",
        "  let leased = claim_lease(pool, &run, \"agent-2\");",
        "  assert!(start_run(&leased));",
        "  leased",
        "}",
        "fn completely_unrelated_helper(items: &[i32]) -> i32 {",
        "  let mut sum = 0;",
        "  for n in items {",
        "    if *n > 10 { sum += *n * 2; } else { sum += *n; }",
        "  }",
        "  sum",
        "}",
        "#[test]",
        "fn lifecycle_roundtrip_beta() {",
        "  let env = setup();",
        "  let run = create_and_start_enactr_run(&env, \"beta\");",
        "  assert!(start_run(&run));",
        "  assert!(cancel_run(&run));",
        "  let status = fetch_run_status(&env, &run);",
        "  assert_eq!(status, \"cancelled\");",
        "}",
      ].join("\n") + "\n",
    );

    // 3. TS/React: BDD `it("renders ...")` repetitive tests -> structural table_driven_candidates + differently-named fixture builders (`mkAction` vs `buildAction`) + multi-suite prod overlap
    writeFile(
      dir,
      "ui/src/features/flows/flowModel.ts",
      "export function formatStatus(s: string) { return s.toUpperCase(); }\nexport function deriveBadge(s: string) { return s; }\n",
    );
    writeFile(
      dir,
      "ui/src/features/flows/FlowList.test.tsx",
      [
        'import { describe, expect, it } from "vitest";',
        'import { formatStatus, deriveBadge } from "./flowModel";',
        "const mkAction = (overrides = {}) => ({",
        '  id: "act-1",',
        '  name: "build",',
        '  status: "running",',
        '  workspaceId: "ws-1",',
        '  createdAt: "2026-01-01T00:00:00Z",',
        "  ...overrides,",
        "});",
        'describe("FlowList", () => {',
        '  it("renders running status badge for active flow", () => {',
        '    const action = mkAction({ status: "running" });',
        "    const label = formatStatus(action.status);",
        "    const badge = deriveBadge(action.status);",
        '    expect(label).toBe("RUNNING");',
        '    expect(badge).toBe("running");',
        "  });",
        '  it("renders failed status badge for errored flow", () => {',
        '    const action = mkAction({ status: "failed" });',
        "    const label = formatStatus(action.status);",
        "    const badge = deriveBadge(action.status);",
        '    expect(label).toBe("FAILED");',
        '    expect(badge).toBe("failed");',
        "  });",
        '  it("renders queued status badge for pending flow", () => {',
        '    const action = mkAction({ status: "queued" });',
        "    const label = formatStatus(action.status);",
        "    const badge = deriveBadge(action.status);",
        '    expect(label).toBe("QUEUED");',
        '    expect(badge).toBe("queued");',
        "  });",
        '  it("handles completely distinct pagination cursor flow", () => {',
        "    const pages = [{ cursor: 1, rows: [1, 2] }, { cursor: 2, rows: [3] }];",
        "    const merged = pages.flatMap((p) => p.rows);",
        "    expect(merged).toEqual([1, 2, 3]);",
        "  });",
        "});",
      ].join("\n") + "\n",
    );
    writeFile(
      dir,
      "ui/src/features/flows/FlowHistory.test.tsx",
      [
        'import { describe, expect, it } from "vitest";',
        'import { formatStatus, deriveBadge } from "./flowModel";',
        "const buildAction = (patch = {}) => ({",
        '  id: "act-9",',
        '  name: "deploy",',
        '  status: "succeeded",',
        '  workspaceId: "ws-9",',
        '  createdAt: "2026-02-02T00:00:00Z",',
        "  ...patch,",
        "});",
        'describe("FlowHistory", () => {',
        '  it("formats history badges", () => {',
        "    const row = buildAction();",
        "    expect(formatStatus(row.status)).toBe(\"SUCCEEDED\");",
        "    expect(deriveBadge(row.status)).toBe(\"succeeded\");",
        "  });",
        "});",
      ].join("\n") + "\n",
    );

    const fp = measureFootprint(loadConfig(dir), { scanAll: true });
    const fix = fp.test_graph.leads.fixtures_and_scope;

    // 1. No sharding anywhere in graph output
    assert.equal(fp.test_graph.audit_shards, undefined);

    // 2. `setup` is no longer skipped by FRAMEWORK_HELPER_SKIP
    const setupRedecl = fix.redeclared_fixtures.find((r) => r.symbol === "setup" && r.language === "rust");
    assert.ok(setupRedecl);
    assert.equal(setupRedecl.in_shared_fixtures, true);
    assert.equal(setupRedecl.count, 3);

    // 3. Differently-named helper clones caught by `similar_fixtures` (both Rust & TS), unrelated helper NOT included
    const rustClone = fix.similar_fixtures.find(
      (c) =>
        c.language === "rust" &&
        c.members.some((m) => m.name === "create_ready_run") &&
        c.members.some((m) => m.name === "create_and_start_enactr_run"),
    );
    assert.ok(rustClone);
    assert.equal(rustClone.members.some((m) => m.name === "completely_unrelated_helper"), false);

    const tsClone = fix.similar_fixtures.find(
      (c) =>
        c.language === "typescript" &&
        c.members.some((m) => m.name === "mkAction") &&
        c.members.some((m) => m.name === "buildAction"),
    );
    assert.ok(tsClone);

    // 4. BDD `it("renders ...")` repetitive tests caught by structural `table_driven_candidates` (distinct pagination test excluded)
    const bddTable = fix.table_driven_candidates.find(
      (c) => c.file === "ui/src/features/flows/FlowList.test.tsx" && c.reason === "similar_structure",
    );
    assert.ok(bddTable);
    assert.equal(bddTable.count, 3);
    assert.equal(bddTable.tests.some((n) => n.includes("pagination")), false);

    // 5. Cross-file near-duplicate tests caught by `near_duplicate_tests`
    const dupTest = fix.near_duplicate_tests.find(
      (d) =>
        d.tests.some((t) => t.name === "lifecycle_roundtrip_alpha") &&
        d.tests.some((t) => t.name === "lifecycle_roundtrip_beta"),
    );
    assert.ok(dupTest);

    // 6. Cross-file `overlapping_prod_targets` catches unit+integration (Rust) AND multi-suite symbol overlap (TS)
    const rustOverlap = fix.overlapping_prod_targets.find((o) => o.file === "crates/server/src/lifecycle.rs");
    assert.ok(rustOverlap);
    assert.equal(rustOverlap.overlap_kind, "unit_and_integration");
    assert.equal(rustOverlap.test_file_count, 3);
    assert.deepEqual(rustOverlap.shared_symbols, ["cancel_run", "start_run"]);

    const tsOverlap = fix.overlapping_prod_targets.find((o) => o.file === "ui/src/features/flows/flowModel.ts");
    assert.ok(tsOverlap);
    assert.equal(tsOverlap.overlap_kind, "multi_suite");
    assert.equal(tsOverlap.test_file_count, 2);
    assert.deepEqual(tsOverlap.shared_symbols, ["deriveBadge", "formatStatus"]);
  });
});

test("enforces zero-sharding and zero-deferral invariants across skill playbooks and CLI analysis", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const skillMd = fs.readFileSync(path.join(repoRoot, "skills/certify/SKILL.md"), "utf8");
  const auditMd = fs.readFileSync(path.join(repoRoot, "skills/certify/reference/audit.md"), "utf8");
  const queryMjs = fs.readFileSync(path.join(repoRoot, "skills/certify/scripts/certify_cli/analysis/query.mjs"), "utf8");
  const overlayMjs = fs.readFileSync(
    path.join(repoRoot, "skills/certify/scripts/certify_cli/analysis/coverage_overlay.mjs"),
    "utf8",
  );

  // Code must never reintroduce shard splitting or shard-localized coverage slicing
  for (const [name, src] of [
    ["query.mjs", queryMjs],
    ["coverage_overlay.mjs", overlayMjs],
  ]) {
    assert.doesNotMatch(src, /\baudit_shards\b|\bbuildAuditShards\b|\battachShardCoverage\b/, `${name} must not reintroduce sharding`);
  }

  // Playbooks must never reintroduce sharding, chunking, or deferral escape hatches in any form
  const forbiddenEscapeHatches = [
    /\baudit_shards\b/i,
    /\bparallel\s+shard/i,
    /\bmulti-chunk\b/i,
    /\bpartition(?:ed)?\s+by\b/i,
    /\bdeferred\s+(?:shards|suites|chunks)\b/i,
    /\bimpractical\b/i,
    /\baudit\s+the\s+highest-risk\b/i,
    /\bmax\s+2[–-]3\s+(?:at\s+once|concurrent)\b/i,
  ];
  for (const [name, doc] of [
    ["SKILL.md", skillMd],
    ["audit.md", auditMd],
  ]) {
    for (const re of forbiddenEscapeHatches) {
      assert.doesNotMatch(doc, re, `${name} must not contain sharding/deferral escape hatch matching ${re}`);
    }
  }
});

test("tightens Rust import resolution, detects orphaned unused_shared_fixtures, and removes silent lead truncation", () => {
  withTempRepo((dir) => {
    writeFile(dir, "crates/server/Cargo.toml", '[package]\nname = "server"\nversion = "0.1.0"\n');
    writeFile(dir, "crates/server/src/core/mod.rs", "pub mod lifecycle;\npub mod notifications;\npub fn root_entry() -> u32 { 1 }\n");
    writeFile(dir, "crates/server/src/core/lifecycle/run.rs", "pub fn start_run() -> u32 { 42 }\n");
    writeFile(
      dir,
      "crates/server/src/core/notifications/worker/execute.rs",
      "pub fn deliver_alert() -> u32 { 7 }\n",
    );

    // Shared test_helper with:
    //  - used_by_test (called by integration test -> spared)
    //  - used_by_sibling_helper (called by used_by_test -> spared via used_outside_def)
    //  - dead_legacy_harness (never called anywhere -> flagged as unused_shared_fixtures)
    writeFile(
      dir,
      "crates/server/tests/common/mod.rs",
      [
        "fn used_by_sibling_helper() -> u32 {",
        "  let x = 1;",
        "  x + 1",
        "}",
        "pub fn used_by_test() -> u32 {",
        "  used_by_sibling_helper() + 1",
        "}",
        "pub fn dead_legacy_harness() -> u32 {",
        "  let a = 10;",
        "  let b = 20;",
        "  a + b",
        "}",
        "pub fn mounted_route_handler() -> u32 {",
        "  let a = 1;",
        "  a + 2",
        "}",
      ].join("\n") + "\n",
    );
    // Second test_helper referencing `mounted_route_handler` by function pointer (not a `()` call) -> spared
    writeFile(
      dir,
      "crates/server/tests/common/router.rs",
      "pub fn routes() -> Vec<fn() -> u32> { vec![super::mounted_route_handler] }\n",
    );

    // Integration test imports `server::core::lifecycle::run::start_run` (NOT `core/mod.rs` and NOT `notifications/worker/execute.rs`)
    writeFile(
      dir,
      "crates/server/tests/run_contract.rs",
      [
        "mod common;",
        "use server::core::lifecycle::run::start_run;",
        "#[test]",
        "fn starts_run_via_helper() {",
        "  let _ = common::used_by_test();",
        "  assert_eq!(start_run(), 42);",
        "}",
      ].join("\n") + "\n",
    );
    // Integration test with shallow `use server::core;` must NOT flood deeply nested `notifications/worker/execute.rs`
    writeFile(
      dir,
      "crates/server/tests/core_shallow.rs",
      [
        "use server::core;",
        "#[test]",
        "fn checks_root_entry() {",
        "  assert_eq!(core::root_entry(), 1);",
        "}",
      ].join("\n") + "\n",
    );

    const fp = measureFootprint(loadConfig(dir), { scanAll: true });
    const leads = fp.test_graph.leads;

    // 1. Orphaned shared helper flagged; live helpers spared
    const unusedShared = leads.fixtures_and_scope.unused_shared_fixtures;
    assert.equal(unusedShared.some((u) => u.name === "dead_legacy_harness" && u.file === "crates/server/tests/common/mod.rs"), true);
    assert.equal(unusedShared.some((u) => u.name === "used_by_test"), false);
    assert.equal(unusedShared.some((u) => u.name === "used_by_sibling_helper"), false);
    assert.equal(unusedShared.some((u) => u.name === "mounted_route_handler"), false);

    // 2. Deeply nested `notifications/worker/execute.rs` is NOT falsely marked exercised by shallow `use server::core;`
    const shallowRec = fp.test_graph.test_files.find((f) => f.file === "crates/server/tests/core_shallow.rs");
    assert.ok(shallowRec);
    assert.equal(
      shallowRec.exercises.files.some((ef) => ef.file.includes("notifications/worker/execute.rs")),
      false,
    );

    // 3. `run_contract.rs` exercises `lifecycle/run.rs`, NOT distant ancestor `core/mod.rs`
    const runRec = fp.test_graph.test_files.find((f) => f.file === "crates/server/tests/run_contract.rs");
    assert.ok(runRec);
    assert.equal(runRec.exercises.files.some((ef) => ef.file === "crates/server/src/core/lifecycle/run.rs"), true);
    assert.equal(runRec.exercises.files.some((ef) => ef.file === "crates/server/src/core/mod.rs"), false);

    // 4. Verify query.mjs no longer silently truncates verification/reachability lead arrays
    const repoRoot = path.resolve(__dirname, "../..");
    const queryMjs = fs.readFileSync(path.join(repoRoot, "skills/certify/scripts/certify_cli/analysis/query.mjs"), "utf8");
    const leadsBlock = queryMjs.slice(queryMjs.indexOf("const filteredLeads = {"));
    assert.doesNotMatch(leadsBlock, /\.slice\s*\(\s*0\s*,\s*\d+\s*\)/, "filteredLeads must not silently truncate signals");

    // 5. Split persistence: annotations live in committed annotations.json, graph.json is compact & auto-gitignored,
    // fresh-clone deletion and legacy schema upgrades preserve hash-pinned annotations seamlessly
    const cfg = loadConfig(dir);
    measureFootprint(cfg, { scanAll: true, saveGraph: true });
    annotateSignal(cfg, {
      key: "unused_shared_fixture:crates/server/tests/common/mod.rs:dead_legacy_harness",
      files: ["crates/server/tests/common/mod.rs"],
      verdict: "benign",
      note: "Keep for upcoming contract tests",
    });
    const gp = path.join(dir, ".certify", "graph.json");
    const ap = path.join(dir, ".certify", "annotations.json");
    assert.equal(fs.existsSync(ap), true);
    const savedAnnotations = JSON.parse(fs.readFileSync(ap, "utf8"));
    assert.ok(savedAnnotations.annotations["unused_shared_fixture:crates/server/tests/common/mod.rs:dead_legacy_harness"]);
    assert.equal("annotations" in JSON.parse(fs.readFileSync(gp, "utf8")), false);
    assert.match(fs.readFileSync(path.join(dir, ".certify", ".gitignore"), "utf8"), /^graph\.json$/m);

    // Fresh-clone simulation: delete gitignored graph.json, rebuild, and verify annotations still suppress signal
    fs.unlinkSync(gp);
    const fromClone = measureFootprint(cfg, { scanAll: true, saveGraph: true });
    assert.equal(
      fromClone.test_graph.leads.fixtures_and_scope.unused_shared_fixtures.some((u) => u.name === "dead_legacy_harness"),
      false,
    );

    // Legacy migration: inline annotations inside an older schema graph.json auto-migrate to annotations.json
    fs.unlinkSync(ap);
    const downgraded = JSON.parse(fs.readFileSync(gp, "utf8"));
    downgraded.schema = 1;
    downgraded.annotations = savedAnnotations.annotations;
    fs.writeFileSync(gp, JSON.stringify(downgraded, null, 2));

    const rebuilt = measureFootprint(cfg, { scanAll: true, saveGraph: true });
    assert.equal(rebuilt.test_graph.schema, 11);
    const rawGraphText = fs.readFileSync(gp, "utf8").trimEnd();
    assert.equal(rawGraphText.includes("\n"), false, "graph.json must be serialized compactly (never pretty-printed)");
    assert.equal("annotations" in JSON.parse(rawGraphText), false);
    assert.equal(fs.existsSync(ap), true, "legacy inline annotations should auto-migrate to annotations.json");
    assert.equal(
      rebuilt.test_graph.leads.fixtures_and_scope.unused_shared_fixtures.some((u) => u.name === "dead_legacy_harness"),
      false,
    );
  });
});
