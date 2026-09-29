// The test double for the in-app browser's ElectronBindings (ARCHITECTURE §5.19a): readClipboard / writeClipboard / pickFiles /
// displayScale. Tests build the service graph in plain node, so the Mac's clipboard and open panel are never touched: the clipboard is
// an in-memory record, the open panel answers what the test put in `picks` (null: cancelled), and the display is 1×.
//
// Like fakeSecrets.ts it lives in tests/setup to be typechecked with the suite; nothing imports it automatically.

export interface FakeBrowserBindings {
  readClipboard(): Promise<{ text: string; html: string }>;
  writeClipboard(c: { text: string; html?: string }): Promise<void>;
  pickFiles(o: { multiple: boolean; conversationId: string }): Promise<string[] | null>;
  displayScale(): number;
  /** What was written, oldest first. */
  readonly written: { text: string; html?: string }[];
  /** What readClipboard answers. */
  clipboard: { text: string; html: string };
  /** Answers for pickFiles, in order (an empty list answers null). */
  readonly picks: (string[] | null)[];
}

export function fakeBrowserBindings(): FakeBrowserBindings {
  const fake: FakeBrowserBindings = {
    written: [],
    clipboard: { text: '', html: '' },
    picks: [],
    readClipboard: async () => ({ ...fake.clipboard }),
    writeClipboard: async (c) => {
      fake.written.push({ ...c });
      fake.clipboard = { text: c.text, html: c.html ?? '' };
    },
    pickFiles: async () => (fake.picks.length ? fake.picks.shift() ?? null : null),
    displayScale: () => 1,
  };
  return fake;
}
