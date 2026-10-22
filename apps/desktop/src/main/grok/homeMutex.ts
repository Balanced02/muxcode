// One Grok home, one grok at a time while it starts (docs/ARCHITECTURE.md §5.3b, grok design D14). Every grok start rewrites the home's `auth.json`
// (TF 10.3), and whether two processes refreshing one home race is unknown (TF 10.11 q9), so the probe, `grok login` / `logout` and a
// session's engine start run one after another per home. A session's engine holds the home only while it starts; the probes that would
// rotate the credential under a live engine are skipped by their owner (UsageMonitor, AccountService's refresh), not here.
//
// Keyed on the account's `configDir` byte for byte, `null` (GROK_HOME unset, `~/.grok`) as GROK_DEFAULT_HOME_KEY. Two spellings of one
// folder cannot both be Grok homes (assertValidGrokHome requires a realpath), so no canonicalisation is needed.

export const GROK_DEFAULT_HOME_KEY = '<grok-default>';

export function grokHomeKey(configDir: string | null): string {
  return configDir ?? GROK_DEFAULT_HOME_KEY;
}

export class HomeMutex {
  /** The tail of each home's queue, and how many callers it holds (running or waiting). */
  private readonly tails = new Map<string, { tail: Promise<void>; holders: number }>();

  /**
   * Runs `fn` once every earlier caller for the same home has settled; callers for other homes run at once. Resolves or rejects as `fn`
   * does; a caller that throws does not block the next one.
   */
  withHome<T>(configDir: string | null, fn: () => T | Promise<T>): Promise<T> {
    const key = grokHomeKey(configDir);
    const entry = this.tails.get(key) ?? { tail: Promise.resolve(), holders: 0 };
    this.tails.set(key, entry);
    entry.holders++;
    const previous = entry.tail;
    let release!: () => void;
    entry.tail = new Promise<void>((resolve) => { release = resolve; });
    // Released before the caller sees its result, so held() is already false when it resumes.
    const done = () => {
      if (--entry.holders === 0 && this.tails.get(key) === entry) this.tails.delete(key);
      release();
    };
    return previous.then(() => fn()).then(
      (value) => {
        done();
        return value;
      },
      (err: unknown) => {
        done();
        throw err;
      },
    );
  }

  /** True while a caller for this home runs or waits. */
  held(configDir: string | null): boolean {
    return (this.tails.get(grokHomeKey(configDir))?.holders ?? 0) > 0;
  }
}

/** The app's one mutex (main is one process; tests that need isolation make their own HomeMutex). */
export const homeMutex = new HomeMutex();

export function withHome<T>(configDir: string | null, fn: () => T | Promise<T>): Promise<T> {
  return homeMutex.withHome(configDir, fn);
}
