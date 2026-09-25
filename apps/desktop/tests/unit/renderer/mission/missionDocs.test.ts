// The prose that shows contributors what Mission Control is (docs/TEAM-OF-AGENTS.md, and its shorter version in CONTRIBUTIONS.md) says
// what the app does (DESIGN §6.8, ARCHITECTURE §6 "Mission Control inbox"): an inbox by default — readMissionView's default — with the
// board one toggle away. It went stale once, calling Mission Control "a board of sessions" and sending questions to "Mission Control's
// Awaiting you column", a board filter that no longer is where anything waiting is answered.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readMissionView } from '../../../../src/renderer/src/components/mission/missionView';

const ROOT = path.resolve(__dirname, '../../../../../..');
const prose = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\s+/g, ' ');

describe('what the contributor docs say Mission Control is', () => {
  it('the inbox is the default view, and the docs say so rather than calling it a board', () => {
    expect(readMissionView(undefined)).toBe('inbox');
    for (const file of ['docs/TEAM-OF-AGENTS.md', 'CONTRIBUTIONS.md']) {
      const text = prose(file);
      expect(/Mission Control\*{0,2} is a board/i.test(text), `${file} calls Mission Control a board`).toBe(false);
      expect(/Awaiting you column/i.test(text), `${file} sends what waits to the board's Awaiting you column`).toBe(false);
      expect(text.includes("Mission Control's inbox"), `${file} names Mission Control's inbox`).toBe(true);
    }
    const team = prose('docs/TEAM-OF-AGENTS.md');
    expect(team.includes('**Mission Control** is an inbox of sessions'), 'TEAM-OF-AGENTS.md says what Mission Control is').toBe(true);
    expect(team.includes('board of sessions, in status columns, is one toggle away (DESIGN §6.8)'), 'the board is one toggle away').toBe(true);
    // DESIGN §6.8 is the spec both point at: Inbox first, and the default.
    expect(/Two views behind an \*\*Inbox \| Board\*\* toggle.*?\*\*Inbox\*\* is the default/.test(prose('docs/DESIGN.md')), 'DESIGN §6.8').toBe(true);
  });
});
