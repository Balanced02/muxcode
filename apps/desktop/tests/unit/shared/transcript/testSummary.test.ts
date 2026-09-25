// testSummary (shared/transcript/testSummary.ts): the counts a test run prints at its end, per runner, from real-shaped output —
// colours, CR/LF, npm's wrapper lines, several runs in one output — and nothing at all for output it does not recognise.
// Placeholder paths only (/Users/alex/Projects/harbor, example.com/harbor).
import { describe, expect, it } from 'vitest';
import { TEST_SUMMARY_SCAN_CHARS, testSummary } from '@shared/transcript/testSummary';

const ESC = '\x1b';

describe('vitest', () => {
  it('reads an all-green run', () => {
    const out = [
      '', '> harbor@1.0.0 test', '> vitest run sync', '',
      ' RUN  v3.2.4 /Users/alex/Projects/harbor', '',
      ' ✓ src/sync/queue.test.ts (6 tests) 14ms',
      ' ✓ src/sync/migration.test.ts (4 tests) 9ms', '',
      ' Test Files  2 passed (2)',
      '      Tests  10 passed (10)',
      '   Start at  10:12:01',
      '   Duration  412ms (transform 120ms, setup 0ms, collect 200ms, tests 23ms, environment 0ms, prepare 150ms)', '',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'vitest', passed: 10, failed: 0 });
  });

  it('reads failures, skipped and todo through the colour codes (todo counts as skipped)', () => {
    const out = [
      `${ESC}[31m ❯ ${ESC}[39msrc/sync/queue.test.ts (5 tests | 2 failed) 31ms`,
      `   ${ESC}[31m×${ESC}[39m retries on failure`,
      '',
      ` Test Files  ${ESC}[1m${ESC}[31m1 failed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[1m${ESC}[32m3 passed${ESC}[39m${ESC}[22m${ESC}[90m (4)${ESC}[39m`,
      `      Tests  ${ESC}[1m${ESC}[31m2 failed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[1m${ESC}[32m40 passed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[33m3 skipped${ESC}[39m${ESC}[2m | ${ESC}[22m1 todo${ESC}[90m (46)${ESC}[39m`,
      `${ESC}[2m   Start at ${ESC}[22m 09:30:12`,
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'vitest', passed: 40, failed: 2, skipped: 4 });
  });

  it('adds up the runs of several workspaces, and tolerates CRLF', () => {
    const run = (tests: string) => [' Test Files  1 passed (1)', `      Tests  ${tests}`, '   Duration  200ms'].join('\r\n');
    const out = ['> npm test --workspaces', run('4 passed (4)'), '', run('1 failed | 6 passed (7)')].join('\r\n');
    expect(testSummary(out)).toEqual({ framework: 'vitest', passed: 10, failed: 1 });
  });

  it('never guesses from a cut or inconsistent summary', () => {
    expect(testSummary(' Test Files  1 failed | 3 passed (4)\n      Tests  2 failed | 40 pas')).toBeUndefined();
    // The parts do not add up to the total it prints: garbled.
    expect(testSummary('      Tests  2 failed | 40 passed (50)')).toBeUndefined();
    // A word vitest does not print.
    expect(testSummary('      Tests  2 exploded | 40 passed (42)')).toBeUndefined();
    // A run that collected nothing has no counts to report.
    expect(testSummary(' Test Files  no tests\n      Tests  no tests\n')).toBeUndefined();
  });
});

describe('jest', () => {
  it('reads a failing run', () => {
    const out = [
      'PASS src/sum.test.js', 'FAIL src/sync.test.js', '  ● sync › retries', '',
      '    expect(received).toBe(expected) // Object.is equality', '',
      'Test Suites: 1 failed, 1 passed, 2 total',
      'Tests:       1 failed, 7 passed, 8 total',
      'Snapshots:   0 total',
      'Time:        1.234 s',
      'Ran all test suites.',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'jest', passed: 7, failed: 1 });
  });

  it('counts skipped and todo as skipped, and a filtered run', () => {
    const out = [
      'Test Suites: 1 skipped, 2 passed, 2 of 3 total',
      'Tests:       2 skipped, 1 todo, 12 passed, 15 total',
      'Snapshots:   0 total',
      'Time:        0.8 s, estimated 1 s',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'jest', passed: 12, failed: 0, skipped: 3 });
  });

  it('reads a run with no tests', () => {
    expect(testSummary('Test Suites: 0 total\nTests:       0 total\nSnapshots:   0 total\nTime:        0.3 s')).toEqual({ framework: 'jest', passed: 0, failed: 0 });
  });

  it('needs its "Test Suites:" line, and parts that add up', () => {
    expect(testSummary('Tests:       1 failed, 7 passed, 8 total')).toBeUndefined();
    expect(testSummary('Test Suites: 1 passed, 1 total\nTests:       1 failed, 7 passed, 9 total')).toBeUndefined();
  });
});

describe('mocha', () => {
  it('reads passing, pending and failing', () => {
    const out = [
      '', '  sync',
      '    ✓ pushes pending slots',
      '    ✓ retries on failure (105ms)',
      '    - skips offline slots',
      '    1) keeps order', '', '',
      '  2 passing (130ms)',
      '  1 pending',
      '  1 failing', '',
      '  1) sync',
      '       keeps order:',
      '     AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'mocha', passed: 2, failed: 1, skipped: 1 });
  });

  it('reads a green run in seconds, and one with nothing passing', () => {
    expect(testSummary('  12 passing (2s)\n')).toEqual({ framework: 'mocha', passed: 12, failed: 0 });
    expect(testSummary('  0 passing (3ms)\n  3 failing\n')).toEqual({ framework: 'mocha', passed: 0, failed: 3 });
  });

  it('does not take a stray "failing" line for a summary', () => {
    expect(testSummary('  2 failing\n')).toBeUndefined();
  });
});

describe('pytest', () => {
  it('reads the full report', () => {
    const out = [
      '============================= test session starts ==============================',
      'platform darwin -- Python 3.12.4, pytest-8.3.2, pluggy-1.5.0',
      'rootdir: /Users/alex/Projects/tempo',
      'collected 12 items', '',
      'tests/test_sync.py ....F..s.x..                                           [100%]', '',
      '=================================== FAILURES ===================================',
      '___________________________ test_retries_on_failure ____________________________',
      '=========================== short test summary info ============================',
      'FAILED tests/test_sync.py::test_retries_on_failure - assert 1 == 2',
      '============== 1 failed, 9 passed, 1 skipped, 1 xfailed in 0.42s ===============',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'pytest', passed: 9, failed: 1, skipped: 2 });
  });

  it('reads -q output, errors, warnings and long runs', () => {
    expect(testSummary('........\n12 passed in 0.08s\n')).toEqual({ framework: 'pytest', passed: 12, failed: 0 });
    expect(testSummary('==== 1 error in 0.12s ====')).toEqual({ framework: 'pytest', passed: 0, failed: 1 });
    expect(testSummary('5 passed, 1 xpassed, 2 warnings in 1.01s')).toEqual({ framework: 'pytest', passed: 6, failed: 0 });
    expect(testSummary('========== 3 passed, 2 errors in 65.12s (0:01:05) ==========')).toEqual({ framework: 'pytest', passed: 3, failed: 2 });
    expect(testSummary('============================ no tests ran in 0.01s =============================')).toEqual({ framework: 'pytest', passed: 0, failed: 0 });
  });

  it('never guesses', () => {
    expect(testSummary('=== 2 warnings in 0.10s ===')).toBeUndefined();          // no test result at all
    expect(testSummary('=== 3 passed, 1 frobbed in 0.10s ===')).toBeUndefined();  // a word pytest does not print
    expect(testSummary('=========== 3 passed, 1 fail')).toBeUndefined();         // cut off
  });
});

describe('go test', () => {
  it('counts top-level tests under -v (subtests are part of their parent)', () => {
    const out = [
      '=== RUN   TestAdd',
      '--- PASS: TestAdd (0.00s)',
      '=== RUN   TestParse',
      '=== RUN   TestParse/empty',
      '=== RUN   TestParse/unicode',
      '    parse_test.go:31: got "", want "é"',
      '--- FAIL: TestParse (0.00s)',
      '    --- PASS: TestParse/empty (0.00s)',
      '    --- FAIL: TestParse/unicode (0.00s)',
      '=== RUN   TestSlow',
      '    slow_test.go:12: skipping in short mode',
      '--- SKIP: TestSlow (0.00s)',
      'FAIL',
      'FAIL\texample.com/harbor/parse\t0.004s',
      'FAIL',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'go', passed: 1, failed: 1, skipped: 1 });
  });

  it('counts packages without -v, and says so', () => {
    const out = [
      'ok  \texample.com/harbor/sync\t0.012s',
      'ok  \texample.com/harbor/queue\t(cached)',
      '?   \texample.com/harbor/cmd\t[no test files]',
      '--- FAIL: TestParse (0.00s)',
      '    parse_test.go:31: got "", want "é"',
      'FAIL',
      'FAIL\texample.com/harbor/parse\t0.004s',
      'ok  \texample.com/harbor/store\t0.020s\tcoverage: 81.2% of statements',
      'FAIL',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'go', passed: 3, failed: 1, unit: 'packages' });
    expect(testSummary('# example.com/harbor/parse\nparse.go:4:2: undefined: x\nFAIL\texample.com/harbor/parse [build failed]\nFAIL'))
      .toEqual({ framework: 'go', passed: 0, failed: 1, unit: 'packages' });
  });

  it('has nothing to say about a run cut before any result', () => {
    expect(testSummary('=== RUN   TestAdd\n=== RUN   TestParse\n')).toBeUndefined();
    expect(testSummary('FAIL\n')).toBeUndefined();
  });
});

describe('cargo test', () => {
  it('reads one binary', () => {
    const out = [
      '   Compiling harbor v0.1.0 (/Users/alex/Projects/harbor)',
      '    Finished `test` profile [unoptimized + debuginfo] target(s) in 1.02s',
      '     Running unittests src/lib.rs (target/debug/deps/harbor-1a2b3c4d)', '',
      'running 3 tests',
      'test tests::adds ... ok',
      'test tests::parses ... FAILED',
      'test tests::slow ... ignored', '',
      'failures:', '',
      "---- tests::parses stdout ----",
      "thread 'tests::parses' panicked at src/lib.rs:20:9:", '',
      'test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s', '',
      'error: test failed, to rerun pass `--lib`',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'cargo', passed: 1, failed: 1, skipped: 1 });
  });

  it('adds up every binary and the doc-tests', () => {
    const out = [
      'running 4 tests', 'test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s', '',
      '   Doc-tests harbor', '', 'running 2 tests', 'test src/lib.rs - add (line 5) ... ok',
      'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 3 filtered out; finished in 0.20s',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'cargo', passed: 6, failed: 0 });
  });

  it('ignores a cut result line', () => {
    expect(testSummary('running 3 tests\ntest result: FAILED. 1 passed; 1 fai')).toBeUndefined();
  });
});

describe('node:test', () => {
  it('reads the TAP reporter (non-TTY default), cancelled counts as failed', () => {
    const out = [
      'TAP version 13',
      '# Subtest: adds', 'ok 1 - adds', '  ---', '  duration_ms: 0.5', '  ...',
      '# Subtest: parses', 'not ok 2 - parses', '  ---', '  duration_ms: 1.2', '  ...',
      '1..2',
      '# tests 3', '# suites 0', '# pass 1', '# fail 1', '# cancelled 1', '# skipped 0', '# todo 0', '# duration_ms 45.3',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'node', passed: 1, failed: 2 });
  });

  it('reads the spec reporter', () => {
    const out = [
      '✔ adds (0.5ms)', '✖ parses (1.2ms)', '﹣ offline (0.1ms) # SKIP',
      'ℹ tests 3', 'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0', 'ℹ duration_ms 52.1',
    ].join('\n');
    expect(testSummary(out)).toEqual({ framework: 'node', passed: 1, failed: 1, skipped: 1 });
  });

  it('does not take tape (same keys, no duration_ms) for node:test', () => {
    expect(testSummary('TAP version 13\n# adds\nok 1 should be equal\n\n1..1\n# tests 1\n# pass 1\n\n# ok\n')).toBeUndefined();
  });
});

describe('what is not a test run', () => {
  it('returns undefined for ordinary output, empty output and non-strings', () => {
    expect(testSummary('')).toBeUndefined();
    expect(testSummary('On branch main\nnothing to commit, working tree clean')).toBeUndefined();
    expect(testSummary('total 8\ndrwxr-xr-x  3 alex  staff  96 Sep 24 10:00 src')).toBeUndefined();
    expect(testSummary(undefined as unknown as string)).toBeUndefined();
  });

  it('does not read a summary quoted inside other output (grep, cat -n)', () => {
    expect(testSummary('logs/ci.txt:Test Suites: 1 failed, 1 total\nlogs/ci.txt:Tests:       1 failed, 7 passed, 8 total')).toBeUndefined();
    expect(testSummary('    12\t      Tests  10 passed (10)')).toBeUndefined();
  });

  it('refuses to pick between two different runners in one output', () => {
    const jest = 'Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total';
    const pytest = '============ 2 passed in 0.10s ============';
    expect(testSummary(`${jest}\n${pytest}`)).toBeUndefined();
  });

  it('reads the summary at the end of a very long output', () => {
    const noise = 'x'.repeat(100) + '\n';
    const out = `${noise.repeat(Math.ceil((TEST_SUMMARY_SCAN_CHARS + 50_000) / noise.length))}      Tests  3 passed (3)\n`;
    expect(out.length).toBeGreaterThan(TEST_SUMMARY_SCAN_CHARS);
    expect(testSummary(out)).toEqual({ framework: 'vitest', passed: 3, failed: 0 });
  });
});
