import { describe, expect, it } from "vitest";
import { encodeHlc, HybridClock } from "./hlc";

describe("hybrid logical clock", () => {
  it("always moves forward, even when the device clock stands still or jumps back", () => {
    let now = 1000;
    const clock = new HybridClock("a", () => now);
    const stamps = [clock.tick(), clock.tick()];
    now = 500;
    stamps.push(clock.tick());
    now = 2000;
    stamps.push(clock.tick());
    expect([...stamps].sort()).toEqual(stamps);
    expect(new Set(stamps).size).toBe(4);
  });

  it("orders cause before effect when the device's clock is an hour behind", () => {
    const remote = encodeHlc(3_600_000, 7, "fast");
    const clock = new HybridClock("slow", () => 1000);
    clock.receive(remote);
    expect(clock.tick() > remote).toBe(true);
  });

  it("rolls the counter over into milliseconds instead of breaking string order", () => {
    const clock = new HybridClock("a", () => 1000);
    clock.receive(encodeHlc(1000, 0xffff, "b"));
    expect(clock.tick() > encodeHlc(1000, 0xffff, "b")).toBe(true);
  });
});
