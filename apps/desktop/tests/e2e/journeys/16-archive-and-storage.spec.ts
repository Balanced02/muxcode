// Journey 16: Settings › Storage (ARCHITECTURE §5.8c, DESIGN §6.18) against the real backend — the journey that proves Archive is no
// longer a trapdoor.
//
// Before this change, archiving a session removed it from `projects.summaries`, from `projects.sessions`, from the sidebar and from the
// workspace's "found on disk" list (an archived record still counts as linked), while keeping every byte of it on disk. There was no
// `unarchive` anywhere in the app. So the thing worth walking end to end is not the dialog — it is the round trip: archive it, find it in
// the one list it is now in, restore it, and see it back where it was, with nothing started and nothing deleted.
//
// The stale census is exercised here only as far as a fresh temp HOME allows: every transcript in it belongs to a session MuxCode just
// made, so the honest assertion is that it reports **nothing unclaimed** while still accounting for what is on disk. What it must refuse
// to offer and refuse to delete is pinned against real files in tests/integration/sessions/staleSessions.test.ts.
import { expect, test } from '@playwright/test';
import {
  addProjectViaApi, assistantReply, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, sendMessage,
  setupAccountsViaApi, shoot, waitIdle, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

interface ArchivedLite {
  conversation: { id: string; title: string; archived?: boolean; archivedAt?: number };
  projectName: string;
  transcriptBytes: number;
  transcriptsGone: boolean;
}

interface StaleScanLite {
  profiles: number;
  onDisk: number;
  claimed: number;
  liveSkipped: number;
  sessions: { sessionId: string }[];
  truncated: boolean;
  unreadable: { path: string }[];
}

let w: World;
let s: Launched;
let conversationId: string;
const TITLE = 'Archive round trip';

test.beforeAll(async () => {
  w = await createWorld('archive-and-storage');
  s = await launch(w);
  const accounts = await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const c = await createSessionViaApi(s.page, project.id, { accountId: accounts[0]!.id, title: TITLE });
  conversationId = c.id;
  // One real turn, so the session has a segment with a transcript on disk and the Archived row has bytes to report. The turn has to
  // FINISH — the composer re-enables as soon as the send clears, which is well before the transcript holds the reply.
  await sendMessage(s.page, 'Remember the codeword MARLIN-7');
  await expect(assistantReply(s.page, 'MARLIN-7')).toBeVisible({ timeout: 30_000 });
  await waitIdle(s.page, 30_000);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

const sidebarRow = () => s.page.getByTestId('sidebar').locator(`[data-session-row="${conversationId}"]`);
const storageSection = () => s.page.getByTestId('storage-section');
const archivedRow = () => s.page.getByTestId(`archived-row-${conversationId}`);

test('archiving takes the session out of every list and leaves the disk alone', async () => {
  await expect(sidebarRow()).toBeVisible();

  await mux(s.page, 'conversations.archive', conversationId);

  // Out of the sidebar, out of summaries, out of the project's session list — the three places it used to vanish into.
  await expect(sidebarRow()).toHaveCount(0, { timeout: 15_000 });
  const summaries = await mux<{ conversation: { id: string } }[]>(s.page, 'projects.summaries');
  expect(summaries.map((x) => x.conversation.id)).not.toContain(conversationId);

  // Read-only, not merely hidden: nothing may queue work on a session that is in no list.
  const refused = await s.page.evaluate(async (id) => {
    const api = (globalThis as unknown as { mux: any }).mux;
    try {
      await api.conversations.send(id, 'Are you still there?');
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }, conversationId);
  expect(refused).toMatch(/archived/i);
});

test('Settings › Storage is the one list it is in, and it says what it still costs', async () => {
  await gotoHash(s.page, '#/settings');
  await expect(storageSection()).toBeVisible({ timeout: 15_000 });

  // The row is there, with its project, its size and when it went.
  await expect(archivedRow()).toBeVisible({ timeout: 15_000 });
  await expect(archivedRow()).toContainText(TITLE);
  await expect(archivedRow()).toContainText('harbor');
  await expect(archivedRow()).toContainText('Archived');
  await expect(archivedRow()).not.toContainText('Transcript gone');

  // ...and the endpoint behind it agrees: a real transcript, with real bytes.
  const archived = await mux<ArchivedLite[]>(s.page, 'storage.archived');
  const row = archived.find((a) => a.conversation.id === conversationId)!;
  expect(row.conversation.archived).toBe(true);
  expect(typeof row.conversation.archivedAt).toBe('number');
  expect(row.transcriptsGone).toBe(false);
  expect(row.transcriptBytes).toBeGreaterThan(0);

  await storageSection().scrollIntoViewIfNeeded();
  await shoot(s.page, w, 'storage-archived');
});

test('the census accounts for what is on disk instead of reporting an empty disk', async () => {
  const scan = await mux<StaleScanLite>(s.page, 'storage.scan');
  // Every transcript in this temp HOME belongs to a session MuxCode just made, so nothing is unclaimed...
  expect(scan.sessions).toEqual([]);
  // ...and the counts say so out loud rather than leaving an empty list to be read as an empty disk.
  expect(scan.profiles).toBeGreaterThan(0);
  expect(scan.onDisk).toBeGreaterThan(0);
  expect(scan.claimed).toBeGreaterThan(0);
  expect(scan.truncated).toBe(false);
  expect(scan.unreadable).toEqual([]);

  // An archived session is a record, so it is never offered here: it has its own list.
  await storageSection().scrollIntoViewIfNeeded();
  await s.page.getByRole('button', { name: 'Review…' }).click();
  const panel = s.page.getByTestId('stale-sessions');
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(panel).toContainText('Nothing is unclaimed');
  await expect(panel).toContainText('they do not go to the Trash');
  await shoot(s.page, w, 'storage-review');
  await s.page.keyboard.press('Escape');
});

test('Restore puts it back and starts nothing', async () => {
  await expect(archivedRow()).toBeVisible();
  await archivedRow().getByRole('button', { name: 'Restore' }).click();

  // Gone from the Archived list, back in the sidebar, and back in summaries.
  await expect(archivedRow()).toHaveCount(0, { timeout: 15_000 });
  await expect(sidebarRow()).toBeVisible({ timeout: 15_000 });
  const summaries = await mux<{ conversation: { id: string }; live?: { phase: string } }[]>(s.page, 'projects.summaries');
  const back = summaries.find((x) => x.conversation.id === conversationId)!;
  expect(back).toBeTruthy();
  // Restoring is not resuming: no process came back with the record.
  expect(back.live?.phase === 'running' || back.live?.phase === 'starting').toBe(false);

  // The record is byte-identical to one that was never archived: both keys are gone, not set to false.
  const archived = await mux<ArchivedLite[]>(s.page, 'storage.archived');
  expect(archived.map((a) => a.conversation.id)).not.toContain(conversationId);
  const conv = await mux<{ conversation: Record<string, unknown> }>(s.page, 'conversations.open', conversationId);
  expect('archived' in conv.conversation).toBe(false);
  expect('archivedAt' in conv.conversation).toBe(false);

  // And the conversation it held is still there, which is the whole reason archiving deletes nothing.
  const items = await mux<{ items: { kind: string; text?: string }[] }>(s.page, 'conversations.open', conversationId);
  expect(items.items.some((i) => i.kind === 'assistant_text' && (i.text ?? '').includes('MARLIN-7'))).toBe(true);
});
