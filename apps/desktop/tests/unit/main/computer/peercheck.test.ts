// Main's verdict on what muxcode-peercheck reports about the listener (docs/ARCHITECTURE.md §5.21, TF 5.17). The report itself comes
// from real audit tokens (Swift, `npm run test:helper`, and `npm run helper:probe`); here, every way a report can be wrong is refused.
import { describe, expect, it } from 'vitest';
import {
  judgePeer, LISTENER_MISMATCH_MESSAGE, NO_TEAM_MESSAGE, OTHER_COPY_MESSAGE, PEERCHECK_FAILED_MESSAGE, type PeerIdentity,
} from '../../../../src/main/computer/peercheck';

// The installed release helper: an app of its own in ~/Applications, never inside MuxCode.app (TF 5.17).
const EXE = '/Users/alex/Applications/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper';
const expected = { identifier: 'app.muxcode.computer', executablePath: EXE };
const good: PeerIdentity = { ok: true, pid: 4242, identifier: 'app.muxcode.computer', cdhash: 'ab'.repeat(20), mainExecutable: EXE, sameTeam: true, runtime: true };

describe('judgePeer', () => {
  it('accepts the helper main launched, and keeps its pid', () => {
    expect(judgePeer(good, expected)).toEqual({ ok: true, pid: 4242 });
  });

  it('refuses a listener that fails the requirement (a squatter: another identity or another team)', () => {
    expect(judgePeer({ ok: false, error: 'requirement', pid: 7, identifier: 'com.apple.nc', sameTeam: false }, expected))
      .toEqual({ ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false });
    expect(judgePeer({ ok: false, error: 'no_code' }, expected)).toEqual({ ok: false, message: LISTENER_MISMATCH_MESSAGE, fatal: false });
  });

  it('does not trust ok alone: the identifier, the team and a real pid must agree', () => {
    expect(judgePeer({ ...good, identifier: 'app.muxcode.computer.dev' }, expected)).toMatchObject({ ok: false, message: LISTENER_MISMATCH_MESSAGE });
    expect(judgePeer({ ...good, sameTeam: false }, expected)).toMatchObject({ ok: false, message: LISTENER_MISMATCH_MESSAGE });
    expect(judgePeer({ ...good, pid: 1 }, expected)).toMatchObject({ ok: false, message: LISTENER_MISMATCH_MESSAGE });
    expect(judgePeer({ ...good, pid: undefined }, expected)).toMatchObject({ ok: false, message: LISTENER_MISMATCH_MESSAGE });
    expect(judgePeer({ ...good, mainExecutable: null }, expected)).toMatchObject({ ok: false, message: LISTENER_MISMATCH_MESSAGE });
  });

  it('names another copy of our own helper, by pid, so main can stop it and launch its own', () => {
    const elsewhere = '/Users/alex/Downloads/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper';
    expect(judgePeer({ ...good, mainExecutable: elsewhere }, expected)).toEqual({ ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: 4242 });
  });

  it('pins the installed helper to the cdhash main verified before launching it: an older helper still running is another copy', () => {
    const pinned = { ...expected, cdhash: 'ab'.repeat(20) };
    expect(judgePeer(good, pinned)).toEqual({ ok: true, pid: 4242 });
    expect(judgePeer({ ...good, cdhash: 'AB'.repeat(20) }, pinned)).toEqual({ ok: true, pid: 4242 });   // case does not matter
    expect(judgePeer({ ...good, cdhash: 'cd'.repeat(20) }, pinned)).toEqual({ ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: 4242 });
    expect(judgePeer({ ...good, cdhash: null }, pinned)).toEqual({ ok: false, message: OTHER_COPY_MESSAGE, fatal: false, otherCopy: 4242 });
    // Without a pin (the dev helper), the path is the rule.
    expect(judgePeer({ ...good, cdhash: 'cd'.repeat(20) }, expected)).toEqual({ ok: true, pid: 4242 });
  });

  it('stops for good on an ad-hoc build: nothing can be verified without a team', () => {
    expect(judgePeer({ ok: false, error: 'no_team' }, expected)).toEqual({ ok: false, message: NO_TEAM_MESSAGE, fatal: true });
  });

  it('treats a tool that could not run, timed out or printed nonsense as a failed check', () => {
    for (const error of ['timeout', 'unreadable', 'spawn: ENOENT', 'no_socket', 'no_peer_token']) {
      expect(judgePeer({ ok: false, error }, expected)).toEqual({ ok: false, message: PEERCHECK_FAILED_MESSAGE, fatal: false });
    }
  });
});
