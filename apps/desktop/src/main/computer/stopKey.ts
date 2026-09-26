// The Stop key (owner decision 4, docs/ARCHITECTURE.md §5.21): pressing Esc TWICE within ~400 ms stops Claude while it uses the Mac.
// A single Esc always reaches the owner's app, which is why MuxCode does not register Esc as a global shortcut (that would swallow
// every Esc); the helper watches the keyboard instead and tells main about each Esc key-down (`escape` events), and this decides.

export const DOUBLE_ESC_MS = 400;

export class DoubleEsc {
  private last: number | undefined;

  constructor(private readonly onDouble: () => void, private readonly now: () => number = () => Date.now(), private readonly windowMs = DOUBLE_ESC_MS) {}

  /** One Esc key-down. The second within the window fires, and the pair is spent (a third starts a new pair). */
  press(): void {
    const t = this.now();
    if (this.last !== undefined && t - this.last <= this.windowMs) {
      this.last = undefined;
      this.onDouble();
      return;
    }
    this.last = t;
  }

  reset(): void {
    this.last = undefined;
  }
}
