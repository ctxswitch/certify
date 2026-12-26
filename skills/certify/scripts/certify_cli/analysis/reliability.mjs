/**
 * Comment-safe 13-language determinism & isolation signal scanner.
 * Emits per-file directional signals for LLM verification — never automatic verdicts.
 */

const HASH_COMMENT_LANGS = new Set(["python", "ruby"]);

/**
 * Strip comments while optionally blanking string interiors (preserving line count).
 * When blankStrings=false, string literals stay intact so fixed paths and ports can be scanned.
 */
export function stripCommentsPreserveLines(text, language, { blankStrings = true } = {}) {
  const isHash = HASH_COMMENT_LANGS.has(language);
  const isPhp = language === "php";
  const isRust = language === "rust";
  const out = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];

    // Hash line comments (Python, Ruby, PHP)
    if ((isHash || isPhp) && ch === "#") {
      // Preserve Rust/PHP attributes #[...]
      if (isPhp && next === "[") {
        out.push(ch);
        i += 1;
        continue;
      }
      while (i < len && text[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    // C-style line comments
    if (!isHash && ch === "/" && next === "/") {
      while (i < len && text[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    // C-style block comments (nested in Rust/Swift/Kotlin)
    if (!isHash && ch === "/" && next === "*") {
      const nested = isRust || language === "swift" || language === "kotlin";
      let depth = 1;
      out.push(" ", " ");
      i += 2;
      while (i < len && depth > 0) {
        if (nested && text[i] === "/" && text[i + 1] === "*") {
          depth += 1;
          out.push(" ", " ");
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth -= 1;
          out.push(" ", " ");
          i += 2;
        } else {
          out.push(text[i] === "\n" ? "\n" : " ");
          i += 1;
        }
      }
      continue;
    }

    // Rust raw strings r#"..."#
    if (isRust && ch === "r" && (next === '"' || next === "#")) {
      let j = i + 1;
      let hashes = 0;
      while (j < len && text[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (j < len && text[j] === '"') {
        if (!blankStrings) {
          for (let k = i; k <= j; k += 1) out.push(text[k]);
        } else {
          for (let k = i; k <= j; k += 1) out.push(" ");
        }
        i = j + 1;
        while (i < len) {
          if (text[i] === '"') {
            let match = true;
            for (let h = 0; h < hashes; h += 1) {
              if (text[i + 1 + h] !== "#") {
                match = false;
                break;
              }
            }
            if (match) {
              for (let k = 0; k <= hashes; k += 1) out.push(blankStrings ? " " : text[i + k]);
              i += hashes + 1;
              break;
            }
          }
          out.push(text[i] === "\n" ? "\n" : blankStrings ? " " : text[i]);
          i += 1;
        }
        continue;
      }
    }

    // Python triple-quoted strings
    if (language === "python" && (ch === '"' || ch === "'") && text[i + 1] === ch && text[i + 2] === ch) {
      const q = ch;
      out.push(blankStrings ? " " : q, blankStrings ? " " : q, blankStrings ? " " : q);
      i += 3;
      while (i < len) {
        if (text[i] === "\\" && i + 1 < len) {
          out.push(blankStrings ? " " : text[i], text[i + 1] === "\n" ? "\n" : blankStrings ? " " : text[i + 1]);
          i += 2;
          continue;
        }
        if (text[i] === q && text[i + 1] === q && text[i + 2] === q) {
          out.push(blankStrings ? " " : q, blankStrings ? " " : q, blankStrings ? " " : q);
          i += 3;
          break;
        }
        out.push(text[i] === "\n" ? "\n" : blankStrings ? " " : text[i]);
        i += 1;
      }
      continue;
    }

    // Standard single/double/backtick string literals (skip Rust lifetimes like 'a)
    if (ch === '"' || ch === "`" || (ch === "'" && !isRust)) {
      const quote = ch;
      out.push(quote);
      i += 1;
      while (i < len) {
        const c = text[i];
        if (c === "\\" && quote !== "`" && i + 1 < len) {
          out.push(blankStrings ? " " : c, text[i + 1] === "\n" ? "\n" : blankStrings ? " " : text[i + 1]);
          i += 2;
          continue;
        }
        if (c === quote) {
          out.push(quote);
          i += 1;
          break;
        }
        out.push(c === "\n" ? "\n" : blankStrings ? " " : c);
        i += 1;
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

const SLEEP_PATTERNS = {
  rust: [/\b(?:std::)?thread::sleep\s*\(/g, /\b(?:tokio|async_std)::(?:time|task)::sleep\s*\(/g],
  typescript: [/\bsetTimeout\s*\(/g],
  javascript: [/\bsetTimeout\s*\(/g],
  go: [/\btime\.Sleep\s*\(/g],
  python: [/\b(?:time|asyncio)\.sleep\s*\(/g],
  java: [/\bThread\.sleep\s*\(/g],
  kotlin: [/\bThread\.sleep\s*\(/g, /\bdelay\s*\(/g],
  csharp: [/\b(?:Thread\.Sleep|Task\.Delay)\s*\(/g],
  c: [/\b(?:sleep|usleep|nanosleep)\s*\(/g],
  cpp: [/\b(?:sleep_for|sleep_until|usleep|nanosleep)\s*\(/g],
  ruby: [/\bsleep\s*(?:\(|\d)/g],
  php: [/\b(?:sleep|usleep|time_nanosleep)\s*\(/g],
  swift: [/\b(?:Task\.sleep|Thread\.sleep|usleep)\s*\(/g],
  zig: [/\bstd\.(?:time|Thread)\.sleep\s*\(/g],
};

const WALL_CLOCK_PATTERNS = {
  rust: [/\b(?:SystemTime::now|Utc::now|Local::now)\s*\(/g],
  typescript: [/\bDate\.now\s*\(/g, /\bnew\s+Date\s*\(\s*\)/g],
  javascript: [/\bDate\.now\s*\(/g, /\bnew\s+Date\s*\(\s*\)/g],
  go: [/\btime\.Now\s*\(/g],
  python: [/\b(?:datetime\.(?:now|utcnow|today)|time\.time)\s*\(/g],
  java: [/\b(?:System\.currentTimeMillis|Instant\.now|LocalDateTime\.now|ZonedDateTime\.now|OffsetDateTime\.now)\s*\(/g],
  kotlin: [/\b(?:System\.currentTimeMillis|Instant\.now|LocalDateTime\.now|ZonedDateTime\.now)\s*\(/g],
  csharp: [/\bDateTime(?:Offset)?\.(?:Now|UtcNow)\b/g],
  c: [/\b(?:gettimeofday|clock_gettime)\s*\(/g, /\btime\s*\(\s*NULL\s*\)/g],
  cpp: [/\b(?:system_clock::now|gettimeofday|clock_gettime)\s*\(/g],
  ruby: [/\b(?:Time\.now|DateTime\.now|Date\.today)\b/g],
  php: [/\b(?:time\s*\(\s*\)|microtime\s*\(|new\s+DateTime(?:Immutable)?\s*\(\s*\))/g],
  swift: [/\bDate\s*\(\s*\)/g],
  zig: [/\bstd\.time\.(?:timestamp|milliTimestamp|microTimestamp|nanoTimestamp)\s*\(/g],
};

const UNSEEDED_RNG_PATTERNS = {
  rust: [/\b(?:rand::random|thread_rng|rand::rng)\s*\(/g],
  typescript: [/\bMath\.random\s*\(/g],
  javascript: [/\bMath\.random\s*\(/g],
  go: [/\brand\.(?:Int|Intn|Int63|Int63n|Float64|Float32|Uint32|Uint64)\s*\(/g],
  python: [/\brandom\.(?:random|randint|randrange|choice|shuffle|uniform)\s*\(/g],
  java: [/\b(?:Math\.random\s*\(|new\s+Random\s*\(\s*\)|ThreadLocalRandom\.current\s*\()/g],
  kotlin: [/\b(?:Math\.random\s*\(|Random\.Default\b|Random\.next(?:Int|Long|Double|Boolean)\s*\()/g],
  csharp: [/\b(?:new\s+Random\s*\(\s*\)|Random\.Shared\b)/g],
  c: [/\brand\s*\(\s*\)/g],
  cpp: [/\b(?:std::)?rand\s*\(\s*\)|\brandom_device\b/g],
  ruby: [/\b(?:Random\.rand\b|Kernel\.rand\b|\brand\s*\()/g],
  php: [/\b(?:rand|mt_rand|random_int|random_bytes)\s*\(/g],
  swift: [/\b(?:Int|Double|Float|Bool)\.random\s*\(\s*in:/g],
  zig: [/\bstd\.crypto\.random\b/g],
};

const ENV_MUTATION_PATTERNS = {
  rust: [/\b(?:std::)?env::(?:set_var|remove_var)\s*\(/g],
  typescript: [/\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=/g, /\bdelete\s+process\.env\b/g],
  javascript: [/\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=/g, /\bdelete\s+process\.env\b/g],
  go: [/\bos\.(?:Setenv|Unsetenv)\s*\(/g],
  python: [/\bos\.environ\[[^\]]+\]\s*=/g, /\bos\.(?:putenv|unsetenv)\s*\(/g],
  java: [/\bSystem\.(?:setProperty|clearProperty)\s*\(/g],
  kotlin: [/\bSystem\.(?:setProperty|clearProperty)\s*\(/g],
  csharp: [/\bEnvironment\.SetEnvironmentVariable\s*\(/g],
  c: [/\b(?:setenv|putenv|unsetenv)\s*\(/g],
  cpp: [/\b(?:setenv|putenv|unsetenv)\s*\(/g],
  ruby: [/\bENV\[[^\]]+\]\s*=/g, /\bENV\.delete\s*\(/g],
  php: [/\bputenv\s*\(/g, /\$_ENV\[[^\]]+\]\s*=/g],
  swift: [/\b(?:setenv|unsetenv)\s*\(/g],
  zig: [],
};

// Scanned on comment-stripped text with string literals intact (all 13 languages)
const FIXED_TEMP_PATH_RE = /["'`](?:\/(?:tmp|var\/tmp)\/[^"'`\s${}]+|[A-Za-z]:\\\\Temp\\\\[^"'\s]+)["'`]/g;
const HARDCODED_PORT_RE = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):([1-9]\d{1,4})\b/g;

function countMatches(text, patterns) {
  let total = 0;
  for (const re of patterns || []) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += m.length;
  }
  return total;
}

export function scanReliabilitySignals(relPath, testText, language) {
  if (!testText || !language) return null;
  const codeOnly = stripCommentsPreserveLines(testText, language, { blankStrings: true });
  const withStrings = stripCommentsPreserveLines(testText, language, { blankStrings: false });

  const sleepCalls = countMatches(codeOnly, SLEEP_PATTERNS[language]);
  const wallClockCalls = countMatches(codeOnly, WALL_CLOCK_PATTERNS[language]);
  const unseededRandom = countMatches(codeOnly, UNSEEDED_RNG_PATTERNS[language]);
  const envMutations = countMatches(codeOnly, ENV_MUTATION_PATTERNS[language]);
  const fixedTempPaths = countMatches(withStrings, [FIXED_TEMP_PATH_RE]);
  const hardcodedPorts = countMatches(withStrings, [HARDCODED_PORT_RE]);

  if (
    sleepCalls + wallClockCalls + unseededRandom + envMutations + fixedTempPaths + hardcodedPorts === 0
  ) {
    return null;
  }

  return {
    file: relPath,
    language,
    sleep_calls: sleepCalls,
    wall_clock_calls: wallClockCalls,
    unseeded_random: unseededRandom,
    env_mutations: envMutations,
    fixed_temp_paths: fixedTempPaths,
    hardcoded_ports: hardcodedPorts,
  };
}
