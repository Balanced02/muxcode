// What a test run printed, as counts: the "14 passed, 1 failed" an agent card shows under a Bash call that ran the tests. Pure.
//
// It reads only the summary a runner prints at the end of its own output, never the per-test lines of a run it cannot recognise:
// an output that does not carry one of the shapes below returns undefined, and so does one that carries two different runners'
// (a script that runs jest and then pytest has no single answer, and picking one would be a guess). Several summaries of the SAME
// runner are added up, because that is what the output says: npm workspaces print one vitest block per package, and cargo prints one
// `test result:` line per test binary.
//
// Category mapping (the shape has no room for the rest): `skipped` also counts todo tests (never run either) and pytest's xfailed;
// `failed` also counts pytest errors and node:test's cancelled tests; pytest's xpassed counts as passed. Warnings, deselected,
// filtered-out and measured tests are not tests that ran and are not counted.

import { stripAnsi } from './tools';

export type TestFramework = 'vitest' | 'jest' | 'mocha' | 'pytest' | 'go' | 'cargo' | 'node';

export interface TestSummary {
  framework: TestFramework;
  passed: number;
  failed: number;
  /** Tests that did not run (skipped, todo, xfailed); absent when none did. */
  skipped?: number;
  /**
   * The counts are packages, not tests. Only `go test` without `-v`: it names each package `ok` / `FAIL` and prints a line for a
   * failing test only, so the number of passing tests is not in the output — the package counts are what it does say.
   */
  unit?: 'packages';
}

/** Outputs longer than this are read from their end: every runner prints its summary last. */
export const TEST_SUMMARY_SCAN_CHARS = 512 * 1024;

interface Counts { passed: number; failed: number; skipped: number; unit?: 'packages' }

/**
 * The summary of the test run in `output` (a Bash call's output, ANSI and CR/LF tolerated), or undefined when no runner's summary is
 * recognised, when a summary line is garbled (its parts do not add up to the total it prints), or when two runners' summaries appear.
 */
export function testSummary(output: string): TestSummary | undefined {
  if (typeof output !== 'string' || output === '') return undefined;
  const tail = output.length > TEST_SUMMARY_SCAN_CHARS ? output.slice(output.length - TEST_SUMMARY_SCAN_CHARS) : output;
  const text = stripAnsi(tail).replace(/\r\n?/g, '\n');
  const found: { framework: TestFramework; counts: Counts }[] = [];
  for (const [framework, parse] of PARSERS) {
    const counts = parse(text);
    if (counts === 'garbled') return undefined;
    if (counts) found.push({ framework, counts });
  }
  if (found.length !== 1) return undefined;
  const { framework, counts } = found[0]!;
  const out: TestSummary = { framework, passed: counts.passed, failed: counts.failed };
  if (counts.skipped > 0) out.skipped = counts.skipped;
  if (counts.unit) out.unit = counts.unit;
  return out;
}

type Parser = (text: string) => Counts | 'garbled' | undefined;

const n = (s: string | undefined): number => (s === undefined ? 0 : Number.parseInt(s, 10));

/** Adds `parts` ("3 failed", "10 passed", …) into `c` by `words`; false when a part is not one of them (not a summary we know). */
function addParts(c: Counts, parts: readonly string[], words: Readonly<Record<string, keyof Omit<Counts, 'unit'> | null>>): boolean {
  for (const raw of parts) {
    const m = /^(\d+) ([a-z][a-z ]*?)$/.exec(raw.trim());
    if (!m) return false;
    const word = m[2]!;
    if (!(word in words)) return false;
    const key = words[word];
    if (key) c[key] += n(m[1]);
  }
  return true;
}

// ---- vitest -----------------------------------------------------------------------------------------------------------
//       Tests  1 failed | 10 passed | 2 skipped | 1 todo (14)
// No colon, parts joined by `|`, the total in parentheses. "Test Files" (one word short) is the line above it and is not a test count.

const VITEST_LINE = /^[ \t]*Tests[ \t]{2,}(\d.*?)[ \t]+\((\d+)\)[ \t]*$/gm;
const VITEST_WORDS = { passed: 'passed', failed: 'failed', skipped: 'skipped', todo: 'skipped', 'expected fail': 'passed' } as const;

const vitest: Parser = (text) => {
  let c: Counts | undefined;
  for (const m of text.matchAll(VITEST_LINE)) {
    const one: Counts = { passed: 0, failed: 0, skipped: 0 };
    if (!addParts(one, m[1]!.split('|'), VITEST_WORDS)) return 'garbled';
    if (one.passed + one.failed + one.skipped !== n(m[2])) return 'garbled';
    c = sum(c, one);
  }
  return c;
};

// ---- jest -------------------------------------------------------------------------------------------------------------
// Tests:       2 failed, 1 skipped, 1 todo, 30 passed, 34 total      ("30 of 40 total" when a filter left tests out)

const JEST_LINE = /^Tests:[ \t]+(?:(.*?),[ \t]+)?(\d+)(?: of (\d+))? total[ \t]*$/gm;
const JEST_WORDS = { passed: 'passed', failed: 'failed', skipped: 'skipped', todo: 'skipped', pending: 'skipped' } as const;

const jest: Parser = (text) => {
  // "Test Suites:" is printed with every jest summary; without it a bare "Tests: … total" is not known to be jest's.
  if (!/^Test Suites:[ \t]/m.test(text)) return undefined;
  let c: Counts | undefined;
  for (const m of text.matchAll(JEST_LINE)) {
    const one: Counts = { passed: 0, failed: 0, skipped: 0 };
    if (m[1] !== undefined && !addParts(one, m[1].split(','), JEST_WORDS)) return 'garbled';
    if (one.passed + one.failed + one.skipped !== n(m[2])) return 'garbled';
    c = sum(c, one);
  }
  return c;
};

// ---- mocha ------------------------------------------------------------------------------------------------------------
//   12 passing (345ms)
//   2 pending
//   1 failing

const MOCHA_PASSING = /^[ \t]*(\d+) passing \(\d+(?:\.\d+)?[ \t]?(?:ms|s|m|h)\)[ \t]*$/;
const MOCHA_OTHER = /^[ \t]*(\d+) (pending|failing)[ \t]*$/;

const mocha: Parser = (text) => {
  let c: Counts | undefined;
  let open: Counts | undefined;   // the block a "passing" line started: the pending/failing lines follow it directly
  for (const line of text.split('\n')) {
    const passing = MOCHA_PASSING.exec(line);
    if (passing) {
      open = { passed: n(passing[1]), failed: 0, skipped: 0 };
      c = sum(c, open);
      continue;
    }
    const other = open ? MOCHA_OTHER.exec(line) : null;
    if (other && c) {
      if (other[2] === 'failing') c.failed += n(other[1]);
      else c.skipped += n(other[1]);
      continue;
    }
    open = undefined;
  }
  return c;
};

// ---- pytest -----------------------------------------------------------------------------------------------------------
// ============ 3 failed, 10 passed, 2 skipped, 1 xfailed, 1 warning in 1.23s ============      (-q: the same without the rules)
// ============ no tests ran in 0.01s ============

const PYTEST_LINE = /^(?:=+ )?(no tests ran|\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+(?:\.\d+)?s(?: \(\d+:\d{2}:\d{2}\))?(?: =+)?[ \t]*$/gm;
const PYTEST_WORDS = {
  passed: 'passed', xpassed: 'passed', failed: 'failed', error: 'failed', errors: 'failed', skipped: 'skipped', xfailed: 'skipped',
  warning: null, warnings: null, deselected: null, rerun: null,
} as const;

const pytest: Parser = (text) => {
  let c: Counts | undefined;
  for (const m of text.matchAll(PYTEST_LINE)) {
    const one: Counts = { passed: 0, failed: 0, skipped: 0 };
    if (m[1] !== 'no tests ran') {
      if (!addParts(one, m[1]!.split(','), PYTEST_WORDS)) return 'garbled';
      // "2 warnings in 0.1s" alone is not a test result.
      if (!/\d+ (?:x?passed|failed|errors?|skipped|xfailed)\b/.test(m[1]!)) continue;
    }
    c = sum(c, one);
  }
  return c;
};

// ---- go test ----------------------------------------------------------------------------------------------------------
// -v:   --- PASS: TestAdd (0.00s)          top-level results at column 0; subtests are indented under their parent
// else: ok  	example.com/harbor/sync	0.004s      FAIL	example.com/harbor/sync	0.004s

const GO_RESULT = /^--- (PASS|FAIL|SKIP): \S+ \(\d+(?:\.\d+)?s\)/gm;
const GO_PACKAGE = /^(ok|FAIL)[ \t]+\S+[ \t]+(?:\d+(?:\.\d+)?s|\(cached\)|\[build failed\]|\[setup failed\])/gm;

const go: Parser = (text) => {
  if (/^=== RUN[ \t]/m.test(text)) {
    const c: Counts = { passed: 0, failed: 0, skipped: 0 };
    let any = false;
    for (const m of text.matchAll(GO_RESULT)) {
      any = true;
      if (m[1] === 'PASS') c.passed++;
      else if (m[1] === 'FAIL') c.failed++;
      else c.skipped++;
    }
    return any ? c : undefined;
  }
  const c: Counts = { passed: 0, failed: 0, skipped: 0, unit: 'packages' };
  let any = false;
  for (const m of text.matchAll(GO_PACKAGE)) {
    any = true;
    if (m[1] === 'ok') c.passed++;
    else c.failed++;
  }
  return any ? c : undefined;
};

// ---- cargo test -------------------------------------------------------------------------------------------------------
// test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s

const CARGO_LINE = /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; \d+ measured; \d+ filtered out/gm;

const cargo: Parser = (text) => {
  let c: Counts | undefined;
  for (const m of text.matchAll(CARGO_LINE)) c = sum(c, { passed: n(m[1]), failed: n(m[2]), skipped: n(m[3]) });
  return c;
};

// ---- node:test --------------------------------------------------------------------------------------------------------
// # tests 4 / # suites 0 / # pass 3 / # fail 1 / # cancelled 0 / # skipped 0 / # todo 0 / # duration_ms 52.1     (TAP reporter)
// ℹ tests 4 …                                                                                                         (spec reporter)
// tape prints `# tests` / `# pass` / `# fail` too; `# duration_ms` is node's own, so it is what tells them apart.

const NODE_LINE = /^(?:#|ℹ) (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)[ \t]*$/gm;

const node: Parser = (text) => {
  let c: Counts | undefined;
  let block: Partial<Record<string, number>> | undefined;
  const close = () => {
    if (block && block.tests !== undefined && block.pass !== undefined && block.fail !== undefined && block.duration_ms !== undefined) {
      c = sum(c, { passed: block.pass, failed: block.fail + (block.cancelled ?? 0), skipped: (block.skipped ?? 0) + (block.todo ?? 0) });
    }
    block = undefined;
  };
  for (const m of text.matchAll(NODE_LINE)) {
    if (m[1] === 'tests') close();   // each run's summary starts with its test count
    block ??= {};
    block[m[1]!] = Number(m[2]);
  }
  close();
  return c;
};

// -----------------------------------------------------------------------------------------------------------------------

const PARSERS: readonly (readonly [TestFramework, Parser])[] = [
  ['vitest', vitest], ['jest', jest], ['mocha', mocha], ['pytest', pytest], ['go', go], ['cargo', cargo], ['node', node],
];

function sum(a: Counts | undefined, b: Counts): Counts {
  if (!a) return { ...b };
  a.passed += b.passed;
  a.failed += b.failed;
  a.skipped += b.skipped;
  return a;
}
