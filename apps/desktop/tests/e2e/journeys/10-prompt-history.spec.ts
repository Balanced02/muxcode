// Journey 10: prompt history. Messages sent in a session come back with ↑ (newest first, the caret on the first row) and ↓ returns to what
// was typed; a message sent with a file chip comes back with its chip; a second session in the project recalls its own messages first,
// then the first session's; and the history is still there after a relaunch.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, composer, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, readJsonMaybe,
  relaunch, sendMessage, setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type ProjectLite, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let project: ProjectLite;
let first: ConversationLite;

async function openSession(conversationId: string) {
  await gotoHash(s.page, `#/s/${conversationId}`);
  await expect(s.page.getByTestId('session-view')).toBeVisible();
  await expect(composer(s.page)).toBeEnabled({ timeout: 15_000 });
}

async function say(text: string) {
  await sendMessage(s.page, text);
  await expect(assistantReply(s.page, `Echo: ${text}`).first()).toBeVisible({ timeout: 20_000 });
  await waitIdle(s.page);
}

test.beforeAll(async () => {
  w = await createWorld('prompt-history');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  project = await addProjectViaApi(s.page, w.repo);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('↑ recalls the messages sent in this session, newest first; ↓ brings back what was typed', async () => {
  const { page } = s;
  const accounts = await accountsByAlias(page);
  first = await createSessionViaApi(page, project.id, { accountId: accounts['claude']!.id, title: 'Layout pass' });
  await openSession(first.id);
  await say('Plan the carer home layout pass');
  await say('Run the snapshot tests');

  const box = composer(page);
  const position = page.getByTestId('history-position');
  await box.fill('half typed');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Run the snapshot tests');
  await expect(position).toHaveText('History 2/2');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Plan the carer home layout pass');
  await expect(position).toHaveText('History 1/2');
  await shoot(page, w, '01-history-recalled');
  await box.press('ArrowDown');
  await expect(box).toHaveValue('Run the snapshot tests');
  await box.press('ArrowDown');
  await expect(box).toHaveValue('half typed');
  await expect(position).toHaveCount(0);

  // A recalled message is sent like a typed one (and is not recorded twice).
  await box.fill('');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Run the snapshot tests');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(assistantReply(page, 'Echo: Run the snapshot tests')).toHaveCount(2, { timeout: 20_000 });
  await waitIdle(page);
});

test('a message sent with a file chip comes back with it; a second session recalls its own messages first, then the project\'s', async () => {
  const { page } = s;
  const accounts = await accountsByAlias(page);
  const second = await createSessionViaApi(page, project.id, { accountId: accounts['claude']!.id, title: 'Readme pass' });
  await openSession(second.id);
  const box = composer(page);
  await box.fill('Tighten the intro in @READ');
  await page.getByTestId('mention-popover').getByRole('option', { name: /README\.md/ }).click();
  await expect(page.getByTestId('composer-chip')).toHaveAttribute('title', 'README.md');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(page.getByTestId('composer-chip')).toHaveCount(0);
  await expect(assistantReply(page, /Echo: Tighten the intro in/)).toBeVisible({ timeout: 20_000 });
  await waitIdle(page);

  await box.press('ArrowUp');
  await expect(box).toHaveValue('Tighten the intro in');
  await expect(page.getByTestId('composer-chip')).toHaveAttribute('title', 'README.md');
  await expect(page.getByTestId('history-position')).toHaveText('History 3/3');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Run the snapshot tests');                  // the first session's, newest first
  await expect(page.getByTestId('composer-chip')).toHaveCount(0);
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Plan the carer home layout pass');
  await shoot(page, w, '02-history-other-session');
  await box.press('ArrowDown');
  await box.press('ArrowDown');
  await box.press('ArrowDown');
  await expect(box).toHaveValue('');
});

test('the history is kept across a relaunch, in MuxCode\'s own file', async () => {
  s = await relaunch(w, s);
  await expect(s.page.getByTestId('shell-sidebar')).toBeVisible({ timeout: 20_000 });
  await openSession(first.id);
  const box = composer(s.page);
  await box.click();
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Run the snapshot tests');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Plan the carer home layout pass');
  await box.press('ArrowUp');
  await expect(box).toHaveValue('Tighten the intro in');                    // then the other session's
  type Saved = { entries: { text: string; conversationId: string; attachments?: { path: string }[] }[] };
  const saved = readJsonMaybe<Saved>(path.join(w.userData, 'prompt-history.json'))!;
  expect(saved.entries.map((e) => e.text)).toEqual(['Plan the carer home layout pass', 'Run the snapshot tests', 'Tighten the intro in']);
  expect(saved.entries[2]!.attachments).toEqual([{ path: 'README.md', kind: 'file' }]);
});
