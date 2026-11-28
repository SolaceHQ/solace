import { describe, expect, it } from "vitest";
import { formatAmount, formatUnitsStr } from "./units";
import { classifyQuery } from "@/lib/validation";

describe("units", () => {
  it("formats exact units", () => {
    expect(formatUnitsStr("1000000000000000000", 18)).toBe("1");
    expect(formatUnitsStr("-1500000", 6)).toBe("-1.5");
    expect(formatUnitsStr("1", 18)).toBe("0.000000000000000001");
  });
  it("formats display amounts", () => {
    expect(formatAmount("1234567890000000000000", 18)).toBe("1,234.56789");
    expect(formatAmount("420000000000", 18)).toBe("0.00000042");
    expect(formatAmount("123", null)).toBe("123 raw");
  });
});

describe("search classification", () => {
  it("classifies inputs without network calls", () => {
    expect(classifyQuery(" 0x" + "a".repeat(64)).kind).toBe("tx");
    expect(classifyQuery("0x" + "B".repeat(40))).toEqual({ kind: "address", value: "0x" + "b".repeat(40) });
    expect(classifyQuery("#124,901,538")).toEqual({ kind: "block", value: "124901538" });
    expect(classifyQuery("hello").kind).toBe("unknown");
  });
});
