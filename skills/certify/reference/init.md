# Certify Init

Day-1 setup for a repository: discover test suites, canonical test and coverage commands, and coverage report format; confirm scopes and exclusions with the user; and write `.certify/config.json` and `.certify/ledger.json`.

## Step 1: Discover repository test setup

Run deterministic discovery:

```bash
<skill-dir>/scripts/certify discover --json
```

Inspect CI workflows (`.github/workflows/`), `Makefile`, and build files (`Cargo.toml`, `package.json`, `go.mod`, `pyproject.toml`, `pom.xml`, `build.gradle*`, `*.csproj`, `CMakeLists.txt`, `Gemfile`, `composer.json`, `Package.swift`, `build.zig`) to confirm the **exact** canonical test command and coverage command the repo uses (or can run locally).

## Step 2: Confirm configuration with the user

Present a concise summary before writing `.certify/config.json`:
1. **Suites & paths:** detected languages, test files/globs, source globs, and excluded generated/vendored paths.
2. **Canonical `test_command`:** exact command that runs the suite.
3. **Canonical `coverage_command`, `coverage_artifact`, and `coverage_format`:** (`lcov`, `gocover`, `cobertura`, `json`, or `auto`). If no coverage tool is installed yet, note it clearly and ask whether to configure one now or leave `coverage_command` empty for now.
4. **Base branch:** default `main` (or detected default branch).

Wait for user confirmation (or adjustments) before writing config.

## Step 3: Write `.certify/config.json` and `.certify/ledger.json`

Create `.certify/config.json`:

```json
{
  "schema": 1,
  "base_branch": "main",
  "test_command": "<canonical test command>",
  "coverage_command": "<canonical coverage command>",
  "coverage_artifact": "<path to coverage report>",
  "coverage_format": "auto",
  "ignore_paths": [
    ".git/**",
    ".certify/**",
    ".cache/**",
    "**/node_modules/**",
    "**/target/**",
    "**/dist/**",
    "**/build/**",
    "**/vendor/**",
    "**/generated/**",
    "**/coverage/**"
  ],
  "suites": [
    {
      "name": "<suite-name>",
      "language": "<lang>",
      "source_paths": ["src/**"],
      "test_paths": ["tests/**"],
      "test_command": "",
      "coverage_command": "",
      "coverage_artifact": "",
      "coverage_format": "auto"
    }
  ],
  "waivers": []
}
```

Initialize `.certify/ledger.json` if it does not exist:

```json
{
  "schema": 1,
  "next_id": 1,
  "findings": []
}
```

## Step 4: Build test graph, verify, and hand off

Build the initial 13-language test relationship graph (`.certify/graph.json`) and verify config health:

```bash
<skill-dir>/scripts/certify footprint --all --save-graph
<skill-dir>/scripts/certify doctor
```

Suggest committing `.certify/config.json`, `.certify/ledger.json`, and `.certify/annotations.json` (once created during audits) — `.certify/graph.json` is auto-gitignored in `.certify/.gitignore`, and `.cache/` should be gitignored — then offer `/certify audit` as the next step.
