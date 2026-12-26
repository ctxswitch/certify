/**
 * Multi-language repository discovery: detects test suites, test commands, and coverage commands across 13 languages.
 */

import fs from "node:fs";
import path from "node:path";
import { measureFootprint } from "./footprint.mjs";

function exists(repoRoot, rel) {
  return fs.existsSync(path.join(repoRoot, rel));
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function detectNodeCommands(repoRoot) {
  const pkgPath = path.join(repoRoot, "package.json");
  const pkg = readJsonSafe(pkgPath);
  if (!pkg) return null;
  const scripts = pkg.scripts || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

  let testCmd = scripts.test ? "npm test" : "";
  let covCmd = "";
  let covArtifact = "";
  let covFormat = "auto";

  if (scripts["test:coverage"] || scripts.coverage) {
    const key = scripts["test:coverage"] ? "test:coverage" : "coverage";
    covCmd = `npm run ${key}`;
  } else if (deps.vitest) {
    testCmd = testCmd || "npx vitest run";
    covCmd = "npx vitest run --coverage --coverage.reporter=lcov --coverage.reporter=json-summary";
    covArtifact = "coverage/lcov.info";
    covFormat = "lcov";
  } else if (deps.jest) {
    testCmd = testCmd || "npx jest";
    covCmd = "npx jest --coverage --coverageReporters=lcov --coverageReporters=json-summary";
    covArtifact = "coverage/lcov.info";
    covFormat = "lcov";
  } else if (deps.c8) {
    covCmd = `npx c8 --reporter=lcov ${testCmd || "npm test"}`;
    covArtifact = "coverage/lcov.info";
    covFormat = "lcov";
  } else if (scripts.test && scripts.test.includes("node --test")) {
    covCmd = scripts.test.replace(
      /node\s+--test/,
      "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info",
    );
    covArtifact = "coverage/lcov.info";
    covFormat = "lcov";
  }

  return { language: deps.typescript ? "typescript" : "javascript", testCmd, covCmd, covArtifact, covFormat };
}

function detectTooling(repoRoot) {
  const detected = [];

  if (exists(repoRoot, "Cargo.toml")) {
    detected.push({
      language: "rust",
      manifest: "Cargo.toml",
      test_command: "cargo test --workspace",
      coverage_command: "cargo llvm-cov --workspace --lcov --output-path coverage/lcov.info",
      coverage_artifact: "coverage/lcov.info",
      coverage_format: "lcov",
    });
  }

  if (exists(repoRoot, "package.json")) {
    const node = detectNodeCommands(repoRoot);
    if (node) {
      detected.push({
        language: node.language,
        manifest: "package.json",
        test_command: node.testCmd,
        coverage_command: node.covCmd,
        coverage_artifact: node.covArtifact,
        coverage_format: node.covFormat,
      });
    }
  }

  if (exists(repoRoot, "go.mod")) {
    detected.push({
      language: "go",
      manifest: "go.mod",
      test_command: "go test ./...",
      coverage_command: "go test -covermode=count -coverprofile=coverage/cover.out ./...",
      coverage_artifact: "coverage/cover.out",
      coverage_format: "gocover",
    });
  }

  if (exists(repoRoot, "pyproject.toml") || exists(repoRoot, "pytest.ini") || exists(repoRoot, "setup.py")) {
    const manifest = exists(repoRoot, "pyproject.toml")
      ? "pyproject.toml"
      : exists(repoRoot, "pytest.ini")
        ? "pytest.ini"
        : "setup.py";
    detected.push({
      language: "python",
      manifest,
      test_command: "pytest",
      coverage_command: "pytest --cov=. --cov-branch --cov-report=xml:coverage/coverage.xml",
      coverage_artifact: "coverage/coverage.xml",
      coverage_format: "cobertura",
    });
  }

  if (exists(repoRoot, "pom.xml")) {
    detected.push({
      language: "java",
      manifest: "pom.xml",
      test_command: "mvn test",
      coverage_command: "mvn test jacoco:report",
      coverage_artifact: "target/site/jacoco/jacoco.xml",
      coverage_format: "jacoco",
    });
  } else if (exists(repoRoot, "build.gradle") || exists(repoRoot, "build.gradle.kts")) {
    const isKts = exists(repoRoot, "build.gradle.kts");
    detected.push({
      language: isKts ? "kotlin" : "java",
      manifest: isKts ? "build.gradle.kts" : "build.gradle",
      test_command: "./gradlew test",
      coverage_command: "./gradlew test jacocoTestReport",
      coverage_artifact: "build/reports/jacoco/test/jacocoTestReport.xml",
      coverage_format: "jacoco",
    });
  }

  const rootEntries = fs.readdirSync(repoRoot);
  const csproj = rootEntries.find((e) => e.endsWith(".sln") || e.endsWith(".csproj"));
  if (csproj) {
    detected.push({
      language: "csharp",
      manifest: csproj,
      test_command: "dotnet test",
      coverage_command: 'dotnet test --collect:"XPlat Code Coverage"',
      coverage_artifact: "TestResults/**/coverage.cobertura.xml",
      coverage_format: "cobertura",
    });
  }

  if (exists(repoRoot, "CMakeLists.txt")) {
    detected.push({
      language: "cpp",
      manifest: "CMakeLists.txt",
      test_command: "ctest --test-dir build --output-on-failure",
      coverage_command: "lcov --capture --directory build --output-file coverage/lcov.info",
      coverage_artifact: "coverage/lcov.info",
      coverage_format: "lcov",
    });
  }

  if (exists(repoRoot, "Gemfile")) {
    const hasSpec = exists(repoRoot, "spec");
    detected.push({
      language: "ruby",
      manifest: "Gemfile",
      test_command: hasSpec ? "bundle exec rspec" : "bundle exec rake test",
      coverage_command: hasSpec ? "COVERAGE=1 bundle exec rspec" : "COVERAGE=1 bundle exec rake test",
      coverage_artifact: "coverage/lcov.info",
      coverage_format: "lcov",
    });
  }

  if (exists(repoRoot, "composer.json")) {
    detected.push({
      language: "php",
      manifest: "composer.json",
      test_command: "vendor/bin/phpunit",
      coverage_command: "vendor/bin/phpunit --coverage-clover coverage/clover.xml",
      coverage_artifact: "coverage/clover.xml",
      coverage_format: "clover",
    });
  }

  if (exists(repoRoot, "Package.swift")) {
    detected.push({
      language: "swift",
      manifest: "Package.swift",
      test_command: "swift test",
      coverage_command: "swift test --enable-code-coverage",
      coverage_artifact: ".build/debug/codecov/lcov.info",
      coverage_format: "lcov",
    });
  }

  if (exists(repoRoot, "build.zig")) {
    detected.push({
      language: "zig",
      manifest: "build.zig",
      test_command: "zig build test",
      coverage_command: "kcov --include-pattern=src/ coverage zig build test",
      coverage_artifact: "coverage/lcov.info",
      coverage_format: "lcov",
    });
  }

  return detected;
}

export function discoverRepo(cfg) {
  const footprint = measureFootprint(cfg, { scanAll: true });
  const tooling = detectTooling(cfg.repoRoot);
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
