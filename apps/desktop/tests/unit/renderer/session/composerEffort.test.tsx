// @vitest-environment jsdom
// "/effort" typed into the composer (DESIGN §6.1, ARCHITECTURE §5.8): a level is a bare setEffort that never touches ultracode (its own
// switch); "/effort ultracode" is the one pick that sets both, xhigh first and then ultracode on.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@shared/models';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-carer-home';

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const textarea = () => screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;
const type = (value: string) => {
  const el = textarea();
  fireEvent.change(el, { target: { value } });
  el.setSelectionRange(value.length, value.length);
};
const enter = async () => {
  await act(async () => {
    fireEvent.keyDown(textarea(), { key: 'Enter' });
  });
};

/** The open session as the store holds it, so the pick knows what ultracode is now. */
function seed(extra: Partial<Conversation>): void {
  const conversation: Conversation = {
    id: CONV, projectId: 'p1', title: 'Carer home', cwd: HARBOR, createdAt: 0, updatedAt: 0, permissionMode: 'default', segments: [],
    origin: 'app', ...extra,
  };
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, conversation } } });
}

describe('/effort in the composer', () => {
  it('/effort low sets the level and leaves ultracode on', async () => {
    seed({ effort: 'xhigh', ultracode: true });
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);

    type('/effort low');
    await enter();

    expect(setEffort).toHaveBeenCalledWith(CONV, 'low');
    expect(setUltracode).not.toHaveBeenCalled();   // ultracode is its own switch and runs at any level
    expect(textarea().value).toBe('');
  });

  it('/effort ultracode is xhigh first, then ultracode on', async () => {
    seed({ effort: 'high' });
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);

    type('/effort ultracode');
    await enter();

    expect(setEffort).toHaveBeenCalledWith(CONV, 'xhigh');            // `/effort ultracode` is xhigh with ultracode on, as the CLI's own (TF 5.10)
    expect(setUltracode).toHaveBeenCalledWith(CONV, true);
    expect(setEffort.mock.invocationCallOrder[0]!).toBeLessThan(setUltracode.mock.invocationCallOrder[0]!);
    expect(send).not.toHaveBeenCalled();                              // it never reaches the CLI as text
  });

  it('leaves ultracode alone for a level, and refuses an unknown level with a notice', async () => {
    seed({ effort: 'low' });
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);

    type('/effort max');
    await enter();
    expect(setEffort).toHaveBeenCalledWith(CONV, 'max');
    expect(setUltracode).not.toHaveBeenCalled();                      // already off: one call, exactly as before ultracode existed

    type('/effort turbo');
    await enter();
    expect(setEffort).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().notices.at(-1)?.message).toContain('ultracode');   // the refusal names every choice
    expect(textarea().value).toBe('/effort turbo');                   // a refused command stays in the draft
  });
});
