// The prose that shows contributors what Mission Control is (CONTRIBUTIONS.md) says what the app does (DESIGN §6.8, ARCHITECTURE §6
// "Mission Control inbox"): an inbox by default — readMissionView's default — with the board one toggle away. It went stale once,
// calling Mission Control "a board of sessions" and sending questions to "Mission Control's Awaiting you column", a board filter that
// no longer is where anything waiting is answered.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readMissionView } from '../../../../src/renderer/src/components/mission/missionView';

const ROOT = path.resolve(__dirname, '../../../../../..');
const prose = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\s+/g, ' ');

describe('what the contributor docs say Mission Control is', () => {
  it('the inbox is the default view, and the docs say so rather than calling it a board', () => {
    expect(readMissionView(undefined)).toBe('inbox');
    const text = prose('CONTRIBUTIONS.md');
    expect(/Mission Control\*{0,2} is a board/i.test(text), 'CONTRIBUTIONS.md calls Mission Control a board').toBe(false);
    expect(/Awaiting you column/i.test(text), "CONTRIBUTIONS.md sends what waits to the board's Awaiting you column").toBe(false);
    expect(text.includes("Mission Control's inbox"), "CONTRIBUTIONS.md names Mission Control's inbox").toBe(true);
    // DESIGN §6.8 is the spec it points at: Inbox first, and the default.
    expect(/Two views behind an \*\*Inbox \| Board\*\* toggle.*?\*\*Inbox\*\* is the default/.test(prose('docs/DESIGN.md')), 'DESIGN §6.8').toBe(true);
  });
});
