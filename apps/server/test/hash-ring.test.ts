import { describe, expect, it } from "vitest";
import { HashRing } from "../src/cluster/hash-ring";

const keys = Array.from({ length: 3000 }, (_, i) => `event-${i}`);

describe("consistent hashing", () => {
  it("spreads events roughly evenly", () => {
    const ring = new HashRing(["a", "b", "c"]);
    for (const node of ["a", "b", "c"]) {
      const share = keys.filter((k) => ring.get(k) === node).length / keys.length;
      expect(share).toBeGreaterThan(0.2);
      expect(share).toBeLessThan(0.47);
    }
  });

  it("moves ONLY the lost server's events when one goes away", () => {
    const before = new HashRing(["a", "b", "c"]);
    const after = new HashRing(["a", "c"]);
    for (const k of keys) {
      if (before.get(k) !== "b") expect(after.get(k)).toBe(before.get(k));
      else expect(after.get(k)).not.toBe("b");
    }
  });

  it("gives the same answer whatever order the servers are listed in", () => {
    const one = new HashRing(["a", "b", "c"]);
    const two = new HashRing(["c", "a", "b"]);
    expect(keys.every((k) => one.get(k) === two.get(k))).toBe(true);
    expect(new HashRing([]).get("x")).toBeNull();
  });
});
