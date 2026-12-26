/**
 * 13-language Resource-boundary extractor (TOUCHES_RESOURCE edges):
 * captures statically observable non-hermetic resource usage (real sleeps, wall clocks,
 * unseeded randomness, global env mutations, fixed temp paths, and hardcoded ports).
 */

import { stripCommentsPreserveLines } from "./lexer.mjs";

const SLEEP_PATTERNS = {
  rust: [/\b(?:std::thread|thread|tokio::time|async_std::task)::sleep\s*\(/g],
  typescript: [/\bsetTimeout\s*\(/g],
  javascript: [/\bsetTimeout\s*\(/g],
  go: [/\btime\.Sleep\s*\(/g],
  python: [/\b(?:time|asyncio)\.sleep\s*\(/g],
  java: [/\bThread\.sleep\s*\(/g, /\bTimeUnit\.\w+\.sleep\s*\(/g],
  kotlin: [/\bThread\.sleep\s*\(/g, /\bdelay\s*\(/g],
  csharp: [/\bThread\.Sleep\s*\(/g, /\bTask\.Delay\s*\(/g],
  c: [/\b(?:sleep|usleep|nanosleep|Sleep)\s*\(/g],
  cpp: [/\b(?:sleep_for|sleep_until|usleep|nanosleep)\s*\(/g],
  ruby: [/(?<![.\w])sleep\s*\(/g],
  php: [/(?<![.\w>])(?:sleep|usleep|time_nanosleep)\s*\(/g],
  swift: [/\b(?:Thread\.sleep|Task\.sleep|usleep)\s*\(/g],
  zig: [/\bstd\.time\.sleep\s*\(/g],
};

const CLOCK_PATTERNS = {
  rust: [/\b(?:SystemTime|Utc|Local|OffsetDateTime|Instant)::now\s*\(/g],
  typescript: [/\bDate\.now\s*\(/g, /\bnew\s+Date\s*\(\s*\)/g],
  javascript: [/\bDate\.now\s*\(/g, /\bnew\s+Date\s*\(\s*\)/g],
  go: [/\btime\.Now\s*\(/g],
  python: [/\b(?:datetime|date)\.(?:now|today|utcnow)\s*\(/g, /\btime\.time\s*\(/g],
  java: [/\b(?:Instant|LocalDateTime|ZonedDateTime|OffsetDateTime|LocalDate)\.now\s*\(/g, /\bSystem\.currentTimeMillis\s*\(/g],
  kotlin: [/\b(?:Instant|LocalDateTime|ZonedDateTime|LocalDate)\.now\s*\(/g, /\bSystem\.currentTimeMillis\s*\(/g],
  csharp: [/\bDateTime(?:Offset)?\.(?:Now|UtcNow)\b/g],
  c: [/(?<![.\w])time\s*\(\s*(?:NULL|0)\s*\)/g, /\bgettimeofday\s*\(/g],
  cpp: [/\bsystem_clock::now\s*\(/g, /\bsteady_clock::now\s*\(/g],
  ruby: [/\b(?:Time|DateTime)\.now\b/g, /\bDate\.today\b/g],
  php: [/(?<![.\w>])time\s*\(\s*\)/g, /\bnew\s+DateTime(?:Immutable)?\s*\(\s*\)/g],
  swift: [/\bDate\s*\(\s*\)/g, /\bDate\.now\b/g],
  zig: [/\bstd\.time\.(?:timestamp|milliTimestamp|nanoTimestamp)\s*\(/g],
};

const RANDOM_PATTERNS = {
  rust: [/\brand::(?:random|thread_rng|rng)\b/g],
  typescript: [/\bMath\.random\s*\(/g],
  javascript: [/\bMath\.random\s*\(/g],
  go: [/\brand\.(?:Int|Intn|Int31|Int63|Float32|Float64|Uint32|Uint64)\s*\(/g],
  python: [/\brandom\.(?:random|randint|choice|uniform|randrange|shuffle)\s*\(/g],
  java: [/\bMath\.random\s*\(/g, /\bnew\s+Random\s*\(\s*\)/g, /\bThreadLocalRandom\.current\s*\(/g],
  kotlin: [/\bRandom\.(?:nextInt|nextDouble|nextLong|nextFloat)\s*\(/g],
  csharp: [/\bnew\s+Random\s*\(\s*\)/g, /\bRandom\.Shared\b/g],
  c: [/(?<![.\w])rand\s*\(\s*\)/g],
  cpp: [/(?<![.\w])rand\s*\(\s*\)/g, /\bstd::random_device\b/g],
  ruby: [/(?<![.\w])rand\s*\(/g, /\bRandom\.rand\b/g],
  php: [/(?<![.\w>])(?:rand|mt_rand|random_int)\s*\(/g],
  swift: [/\b(?:Int|Double|Float|Bool)\.random\s*\(/g],
  zig: [/\bstd\.crypto\.random\b/g],
};

const ENV_PATTERNS = {
  rust: [/\b(?:std::)?env::(?:set_var|remove_var)\s*\(/g],
  typescript: [/\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=/g, /\bdelete\s+process\.env\b/g],
  javascript: [/\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=/g, /\bdelete\s+process\.env\b/g],
  go: [/\bos\.(?:Setenv|Unsetenv)\s*\(/g],
  python: [/\bos\.environ\s*\[[^\]]+\]\s*=/g, /\bos\.(?:putenv|unsetenv)\s*\(/g],
  java: [/\bSystem\.(?:setProperty|clearProperty)\s*\(/g],
  kotlin: [/\bSystem\.(?:setProperty|clearProperty)\s*\(/g],
  csharp: [/\bEnvironment\.SetEnvironmentVariable\s*\(/g],
  c: [/\b(?:setenv|putenv|unsetenv)\s*\(/g],
  cpp: [/\b(?:setenv|putenv|unsetenv)\s*\(/g],
  ruby: [/\bENV\s*\[[^\]]+\]\s*=/g, /\bENV\.delete\s*\(/g],
  php: [/\bputenv\s*\(/g, /\$_ENV\s*\[[^\]]+\]\s*=/g],
  swift: [/\b(?:setenv|unsetenv)\s*\(/g],
  zig: [],
};

const FIXED_TEMP_PATH_RE = /["'`]\/(?:tmp|var\/tmp)\/[A-Za-z0-9._-]+(?:\.[A-Za-z0-9]+)?["'`]/g;
const HARDCODED_PORT_RE = /(?:127\.0\.0\.1|localhost|0\.0\.0\.0):([1-9][0-9]{2,4})\b/g;

function countPatterns(text, patterns) {
  let total = 0;
  for (const re of patterns || []) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += m.length;
  }
  return total;
}

/**
 * Extract statically observable non-hermetic resource touches from a code block or test file.
 * Returns null if the code touches zero flagged resource boundaries.
 */
export function extractResourceTouches(text, language) {
  if (!text || !language) return null;
  const codeOnly = stripCommentsPreserveLines(text, language, { blankStrings: true });
  const withStrings = stripCommentsPreserveLines(text, language, { blankStrings: false });

  const sleep = countPatterns(codeOnly, SLEEP_PATTERNS[language]);
  const wall_clock = countPatterns(codeOnly, CLOCK_PATTERNS[language]);
  const unseeded_random = countPatterns(codeOnly, RANDOM_PATTERNS[language]);
  const env_mutation = countPatterns(codeOnly, ENV_PATTERNS[language]);
  const fixed_temp_path = countPatterns(withStrings, [FIXED_TEMP_PATH_RE]);
  const hardcoded_port = countPatterns(withStrings, [HARDCODED_PORT_RE]);

  const total = sleep + wall_clock + unseeded_random + env_mutation + fixed_temp_path + hardcoded_port;
  if (total === 0) return null;

  return {
    sleep,
    wall_clock,
    unseeded_random,
    env_mutation,
    fixed_temp_path,
    hardcoded_port,
    total,
  };
}
