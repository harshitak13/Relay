// Consistent hashing: decides which server SHOULD own an event.
//
// Why not hash(event) % servers? Going from 3 servers to 2 would change the answer for about
// two thirds of all events, so nearly everything would move at once. On a ring, each server
// owns the stretch before its points; remove a server and only ITS events move.
import { createHash } from "node:crypto";

// Each server is placed on the ring many times. With one point each, the stretches would have
// wildly different lengths and one server could get most of the events.
const POINTS_PER_NODE = 100;

const hash = (value: string) => createHash("md5").update(value).digest().readUInt32BE(0);

export class HashRing {
  private readonly points: { position: number; node: string }[];

  constructor(nodes: Iterable<string>) {
    this.points = [...nodes]
      .flatMap((node) =>
        Array.from({ length: POINTS_PER_NODE }, (_, i) => ({
          position: hash(`${node}#${i}`),
          node,
        })),
      )
      .sort((a, b) => a.position - b.position || (a.node < b.node ? -1 : 1));
  }

  /** The first server at or after the key's position, wrapping around at the end. */
  get(key: string): string | null {
    if (this.points.length === 0) return null;
    const position = hash(key);
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.points[mid]!.position < position) low = mid + 1;
      else high = mid;
    }
    return this.points[low % this.points.length]!.node;
  }
}
