// The network's answer to "where is my Mac?", for the tests: a `MacDiscovery` that says what it is told to, and remembers what it
// was asked. The real one browses mDNS; what matters to the store is only that it answers with addresses, late or never, and that
// nothing it says is trusted.

import type { FoundAddress, MacDiscovery } from '@mobile/remote/discovery';

export class FakeDiscovery implements MacDiscovery {
  /** What the next `find` resolves with. Set it before the connect that should see it. */
  found: FoundAddress[] = [];
  /** Every question asked, in order: the id browsed for and how long the caller was willing to wait. */
  readonly asked: { id: string; timeoutMs: number }[] = [];
  private gate: Promise<void> | undefined;
  private open: (() => void) | undefined;

  /** Holds every answer until `release()`: a scan that has not turned anything up yet. */
  hold(): void {
    this.gate = new Promise<void>((resolve) => {
      this.open = resolve;
    });
  }

  release(): void {
    this.open?.();
    this.gate = undefined;
    this.open = undefined;
  }

  async find(id: string, o: { timeoutMs: number }): Promise<FoundAddress[]> {
    this.asked.push({ id, timeoutMs: o.timeoutMs });
    if (this.gate) await this.gate;
    return this.found.map((a) => ({ ...a }));
  }
}
