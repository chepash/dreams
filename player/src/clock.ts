import type { PageKey } from "./data";

/**
 * Timeline position with the game's page pauses (see the RE notes on sub_822C5800 / sub_82374E28):
 * the timeline stops at each page KeyTime and waits for a press; a press during a page's animation
 * jumps to just before the next KeyTime so the page finishes drawing.
 */
export class Clock {
  pos = 0;
  waiting = false;   // stopped at a page key, waiting for a press
  playing = true;    // user pause
  ended = false;
  private keys: number[];
  private lastPress = -Infinity;

  constructor(pages: PageKey[], readonly length: number) {
    const keys = pages.map((p) => p.key).sort((a, b) => a - b);
    // dr_04 and dr_22 repeat a key; a repeated key would need two presses.
    this.keys = keys.filter((k, i) => i === 0 || k !== keys[i - 1]);
  }

  get pageKeys(): readonly number[] { return this.keys; }

  /** Index of the page being shown (0-based). */
  get page(): number {
    let n = 0;
    for (const k of this.keys) if (k < this.pos || (k === this.pos && !this.waiting)) n++;
    return n;
  }

  tick(dt: number): void {
    if (!this.playing || this.waiting || this.ended) return;
    const next = this.pos + dt;
    for (const k of this.keys) {
      // The game pauses only when Position < KeyTime < newPos (strict), so there a step that lands exactly
      // on a key skips the pause and the page turns by itself. k === next must pause too.
      if (this.pos < k && k <= next) {
        this.pos = k;
        this.waiting = true;
        return;
      }
    }
    this.pos = Math.min(next, this.length);
    if (this.pos >= this.length) this.ended = true;
  }

  /** The page button. Returns what it did. */
  press(now = performance.now() / 1000): "release" | "skip" | "ignored" {
    if (now - this.lastPress < 0.2) return "ignored"; // the game's 0.2 s cooldown
    this.lastPress = now;
    if (this.waiting) {
      this.waiting = false;
      return "release";
    }
    const next = this.keys.find((k) => k > this.pos + 0.01);
    if (next === undefined) return "ignored";
    this.pos = next - 0.01;
    return "skip";
  }

  seek(t: number): void {
    this.pos = Math.max(0, Math.min(t, this.length));
    this.waiting = false;
    this.ended = this.pos >= this.length;
  }

  /** Jump to the start of the previous/next page. */
  stepPage(direction: -1 | 1): void {
    if (direction > 0) {
      const next = this.keys.find((k) => k > this.pos + 0.001);
      this.seek(next ?? this.length);
      if (next !== undefined) this.waiting = true;
    } else {
      const before = this.keys.filter((k) => k < this.pos - 0.5);
      this.seek(before.length > 1 ? before[before.length - 2] + 0.001 : 0);
    }
  }
}
