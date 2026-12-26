/**
 * Multi-language repository discovery: detects test suites, test commands, and coverage commands across 13 languages.
 */

import fs from "node:fs";
import path from "node:path";
import { normalizeRelPath } from "../core/config.mjs";
import { SKIP_DIRS } from "./files.mjs";
import { measureFootprint } from "./footprint.mjs";

function exists(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function detectNodeRunner(pkgDir) {
  if (exists(pkgDir, "bun.lock") || exists(pkgDir, "bun.lockb")) return "bun";
  if (exists(pkgDir, "pnpm-lock.yaml")) return "pnpm";
  if (exists(pkgDir, "yarn.lock")) return "yarn";
  return "npm";
}

function wrapDirCmd(relDir, cmd) {
  if (!cmd) return "";
  return relDir ? `cd ${relDir} && ${cmd}` : cmd;
}

function detectNodeCommands(pkgDir, relDir) {
  const pkgPath = path.join(pkgDir, "package.json");
  const pkg = readJsonSafe(pkgPath);
  if (!pkg) return null;
  const scripts = pkg.scripts || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const runner = detectNodeRunner(pkgDir);
  const runPrefix = runner === "yarn" ? "yarn" : `${runner} run`;

  let testCmd = scripts.test ? (runner === "npm" ? "npm test" : `${runPrefix} test`) : "";
  let covCmd = "";
  let covArtifact = "";
  let covFormat = "auto";

  if (scripts["test:coverage"] || scripts.coverage) {
    const key = scripts["test:coverage"] ? "test:coverage" : "coverage";
    covCmd = `${runPrefix} ${key}`;
    covArtifact = relDir ? `${relDir}/coverage/lcov.info` : "coverage/lcov.info";
  } else if (deps.vitest) {
    testCmd = testCmd || "npx vitest run";
    covCmd = "npx vitest run --coverage --coverage.reporter=lcov --coverage.reporter=json-summary";
    covArtifact = relDir ? `${relDir}/coverage/lcov.info` : "coverage/lcov.info";
    covFormat = "lcov";
  } else if (deps.jest) {
    testCmd = testCmd || "npx jest";
    covCmd = "npx jest --coverage --coverageReporters=lcov --coverageReporters=json-summary";
    covArtifact = relDir ? `${relDir}/coverage/lcov.info` : "coverage/lcov.info";
    covFormat = "lcov";
  } else if (deps.c8) {
    covCmd = `npx c8 --reporter=lcov ${testCmd || "npm test"}`;
    covArtifact = relDir ? `${relDir}/coverage/lcov.info` : "coverage/lcov.info";
    covFormat = "lcov";
  } else if (scripts.test && scripts.test.includes("node --test")) {
    covCmd = scripts.test.replace(
      /node\s+--test/,
      "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info",
    );
    covArtifact = relDir ? `${relDir}/coverage/lcov.info` : "coverage/lcov.info";
    covFormat = "lcov";
  }

  return {
    language: deps.typescript ? "typescript" : "javascript",
    testCmd: wrapDirCmd(relDir, testCmd),
    covCmd: wrapDirCmd(relDir, covCmd),
    covArtifact,
    covFormat,
  };
}

function detectToolingInDir(absDir, relDir, footprint) {
  const detected = [];
  const manifestPath = (name) => (relDir ? `${relDir}/${name}` : name);
  const artifactPath = (rel) => (relDir ? `${relDir}/${rel}` : rel);

  if (exists(absDir, "Cargo.toml")) {
    const cargoText = fs.readFileSync(path.join(absDir, "Cargo.toml"), "utf8");
    const isWs = /^\s*\[workspace\]/m.test(cargoText);
    if (!relDir || isWs) {
      detected.push({
        language: "rust",
        manifest: manifestPath("Cargo.toml"),
        test_command: wrapDirCmd(relDir, isWs ? "cargo test --workspace" : "cargo test"),
        coverage_command: wrapDirCmd(
          relDir,
          isWs
            ? "cargo llvm-cov --workspace --lcov --output-path coverage/lcov.info"
            : "cargo llvm-cov --lcov --output-path coverage/lcov.info",
        ),
        coverage_artifact: artifactPath("coverage/lcov.info"),
        coverage_format: "lcov",
      });
    }
  }

  if (exists(absDir, "package.json")) {
    const node = detectNodeCommands(absDir, relDir);
    if (node) {
      detected.push({
        language: node.language,
        manifest: manifestPath("package.json"),
        test_command: node.testCmd,
        coverage_command: node.covCmd,
        coverage_artifact: node.covArtifact,
        coverage_format: node.covFormat,
      });
    }
  }

  if (exists(absDir, "go.mod")) {
    detected.push({
      language: "go",
      manifest: manifestPath("go.mod"),
      test_command: wrapDirCmd(relDir, "go test ./..."),
      coverage_command: wrapDirCmd(relDir, "go test -covermode=count -coverprofile=coverage/cover.out ./..."),
      coverage_artifact: artifactPath("coverage/cover.out"),
      coverage_format: "gocover",
    });
  }

  if (exists(absDir, "pyproject.toml") || exists(absDir, "pytest.ini") || exists(absDir, "setup.py")) {
    const manifest = exists(absDir, "pyproject.toml")
      ? "pyproject.toml"
      : exists(absDir, "pytest.ini")
        ? "pytest.ini"
        : "setup.py";
    detected.push({
      language: "python",
      manifest: manifestPath(manifest),
      test_command: wrapDirCmd(relDir, "pytest"),
      coverage_command: wrapDirCmd(relDir, "pytest --cov=. --cov-branch --cov-report=xml:coverage/coverage.xml"),
      coverage_artifact: artifactPath("coverage/coverage.xml"),
      coverage_format: "cobertura",
    });
  }

  if (exists(absDir, "pom.xml")) {
    detected.push({
      language: "java",
      manifest: manifestPath("pom.xml"),
      test_command: wrapDirCmd(relDir, "mvn test"),
      coverage_command: wrapDirCmd(relDir, "mvn test jacoco:report"),
      coverage_artifact: artifactPath("target/site/jacoco/jacoco.xml"),
      coverage_format: "jacoco",
    });
  } else if (exists(absDir, "build.gradle") || exists(absDir, "build.gradle.kts")) {
    const isKts = exists(absDir, "build.gradle.kts");
    detected.push({
      language: isKts ? "kotlin" : "java",
      manifest: manifestPath(isKts ? "build.gradle.kts" : "build.gradle"),
      test_command: wrapDirCmd(relDir, "./gradlew test"),
      coverage_command: wrapDirCmd(relDir, "./gradlew test jacocoTestReport"),
      coverage_artifact: artifactPath("build/reports/jacoco/test/jacocoTestReport.xml"),
      coverage_format: "jacoco",
    });
  }

  const entries = fs.readdirSync(absDir);
  const csproj = entries.find((e) => e.endsWith(".sln") || e.endsWith(".csproj"));
  if (csproj) {
    detected.push({
      language: "csharp",
      manifest: manifestPath(csproj),
      test_command: wrapDirCmd(relDir, "dotnet test"),
      coverage_command: wrapDirCmd(relDir, 'dotnet test --collect:"XPlat Code Coverage"'),
      coverage_artifact: artifactPath("TestResults/**/coverage.cobertura.xml"),
      coverage_format: "cobertura",
    });
  }

  if (exists(absDir, "CMakeLists.txt")) {
    const hasCpp = Boolean(footprint.by_language?.cpp);
    const hasC = Boolean(footprint.by_language?.c);
    detected.push({
      language: hasC && !hasCpp ? "c" : "cpp",
      manifest: manifestPath("CMakeLists.txt"),
      test_command: wrapDirCmd(relDir, "ctest --test-dir build --output-on-failure"),
      coverage_command: wrapDirCmd(relDir, "lcov --capture --directory build --output-file coverage/lcov.info"),
      coverage_artifact: artifactPath("coverage/lcov.info"),
      coverage_format: "lcov",
    });
  }

  if (exists(absDir, "Gemfile")) {
    const hasSpec = exists(absDir, "spec");
    detected.push({
      language: "ruby",
      manifest: manifestPath("Gemfile"),
      test_command: wrapDirCmd(relDir, hasSpec ? "bundle exec rspec" : "bundle exec rake test"),
      coverage_command: wrapDirCmd(relDir, hasSpec ? "COVERAGE=1 bundle exec rspec" : "COVERAGE=1 bundle exec rake test"),
      coverage_artifact: artifactPath("coverage/lcov.info"),
      coverage_format: "lcov",
    });
  }

  if (exists(absDir, "composer.json")) {
    detected.push({
      language: "php",
      manifest: manifestPath("composer.json"),
      test_command: wrapDirCmd(relDir, "vendor/bin/phpunit"),
      coverage_command: wrapDirCmd(relDir, "vendor/bin/phpunit --coverage-clover coverage/clover.xml"),
      coverage_artifact: artifactPath("coverage/clover.xml"),
      coverage_format: "clover",
    });
  }

  if (exists(absDir, "Package.swift")) {
    detected.push({
      language: "swift",
      manifest: manifestPath("Package.swift"),
      test_command: wrapDirCmd(relDir, "swift test"),
      coverage_command: "",
      coverage_artifact: "",
      coverage_format: "lcov",
    });
  }

  if (exists(absDir, "build.zig")) {
    detected.push({
      language: "zig",
      manifest: manifestPath("build.zig"),
      test_command: wrapDirCmd(relDir, "zig build test"),
      coverage_command: "",
      coverage_artifact: "",
      coverage_format: "lcov",
    });
  }

  return detected;
}

function detectTooling(repoRoot, footprint) {
  const detected = [...detectToolingInDir(repoRoot, "", footprint)];
  let topEntries;
  try {
    topEntries = fs.readdirSync(repoRoot, { withFileTypes: true });
  } catch {
    return detected;
  }
  topEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of topEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const subAbs = path.join(repoRoot, entry.name);
    const subRel = normalizeRelPath(entry.name);
    detected.push(...detectToolingInDir(subAbs, subRel, footprint));
  }
  return detected;
}

export function discoverRepo(cfg) {
  const footprint = measureFootprint(cfg, { scanAll: true, includeGraph: false });
  const tooling = detectTooling(cfg.repoRoot, footprint);
  const primary = tooling[0] || null;

  return {
    repo_root: cfg.repoRoot,
    config_exists: cfg.exists,
    languages: Object.keys(footprint.by_language).sort(),
    detected_tooling: tooling,
    suggested_defaults: primary
      ? {
          test_command: primary.test_command,
          coverage_command: primary.coverage_command,
          coverage_artifact: primary.coverage_artifact,
          coverage_format: primary.coverage_format,
        }
      : {
          test_command: "",
          coverage_command: "",
          coverage_artifact: "",
          coverage_format: "auto",
        },
    footprint: {
      files_scanned: footprint.files_scanned,
      test_file_count: footprint.test_file_count,
      inline_test_file_count: footprint.inline_test_file_count,
      prod_file_count: footprint.prod_file_count,
      test_cases: footprint.test_cases,
      test_loc: footprint.test_loc,
      prod_loc: footprint.prod_loc,
      test_to_prod_ratio: footprint.test_to_prod_ratio,
      by_language: footprint.by_language,
    },
  };
}
