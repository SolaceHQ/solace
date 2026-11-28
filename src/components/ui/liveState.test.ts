import { describe, expect, it } from "vitest";
import { liveState } from "./LiveStatus";

const base = { hasData: true, error: false, refreshing: false, updatedAt: 1_000, pollMs: 5_000, now: 2_000 };
describe("live data state", () => {
  it("distinguishes connecting, unavailable, live, updating, paused and stale", () => {
    expect(liveState({ ...base, hasData: false })).toBe("connecting");
    expect(liveState({ ...base, hasData: false, error: true })).toBe("unavailable");
    expect(liveState(base)).toBe("live");
    expect(liveState({ ...base, refreshing: true })).toBe("updating");
    expect(liveState({ ...base, paused: true })).toBe("paused");
  });
  it("data with a failed refresh is stale, never live", () => {
    expect(liveState({ ...base, error: true })).toBe("stale");
    expect(liveState({ ...base, error: true, paused: true })).toBe("stale");
  });
  it("an overdue refresh is stale even without an error", () => {
    expect(liveState({ ...base, now: 1_000 + 5_000 * 3 + 5_001 })).toBe("stale");
    expect(liveState({ ...base, paused: true, now: 1_000_000 })).toBe("paused");
  });
});
