// Hybrid Logical Clock (HLC).
//
// Problem: "latest edit wins" needs to know which edit is later, but device clocks disagree.
// A pure counter (Lamport clock) orders cause before effect but knows nothing about real time.
// An HLC is both: wall-clock milliseconds, plus a counter that breaks ties, plus a node id so
// no two timestamps are ever equal. Its one guarantee: if you have SEEN timestamp T, every
// timestamp you create afterwards is greater than T, even if your own clock is behind.
//
// Encoded as a fixed-width string so that plain string comparison is the correct order:
//   "001765432100000:0003:tab-x7f"   =  millis : counter (hex) : node

const HLC_PATTERN = /^(\d{15}):([0-9a-f]{4}):([A-Za-z0-9_-]{1,40})$/;
const MAX_COUNTER = 0xffff;

export function encodeHlc(millis: number, counter: number, node: string): string {
  return `${String(Math.floor(millis)).padStart(15, "0")}:${counter.toString(16).padStart(4, "0")}:${node}`;
}

export function decodeHlc(hlc: string): { millis: number; counter: number; node: string } {
  const match = HLC_PATTERN.exec(hlc);
  if (!match) throw new Error(`Invalid HLC: ${hlc}`);
  return { millis: Number(match[1]), counter: parseInt(match[2]!, 16), node: match[3]! };
}

export const isHlc = (value: unknown): value is string =>
  typeof value === "string" && HLC_PATTERN.test(value);

export const hlcMillis = (hlc: string): number => decodeHlc(hlc).millis;

export class HybridClock {
  private millis = 0;
  private counter = 0;

  constructor(
    private readonly node: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** A timestamp for a new local change. Strictly greater than everything seen so far. */
  tick(): string {
    const physical = Math.floor(this.now());
    if (physical > this.millis) {
      this.millis = physical;
      this.counter = 0;
    } else {
      this.bump();
    }
    return encodeHlc(this.millis, this.counter, this.node);
  }

  /** We saw someone else's timestamp: make sure our next tick() comes after it. */
  receive(remote: string): void {
    const { millis, counter } = decodeHlc(remote);
    if (millis > this.millis) {
      this.millis = millis;
      this.counter = counter;
    } else if (millis === this.millis) {
      this.counter = Math.max(this.counter, counter);
    }
  }

  private bump(): void {
    if (this.counter === MAX_COUNTER) {
      this.millis++;
      this.counter = 0;
    } else {
      this.counter++;
    }
  }
}
