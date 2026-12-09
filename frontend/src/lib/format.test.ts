import { describe, expect, it } from "vitest";
import { ago, date, money, seconds, signedPct, usd } from "./format";

describe("format", () => {
  it("USD compact with a minus sign for negatives", () => {
    expect(usd(1_240_000)).toBe("$1.24M");
    expect(usd(412_000)).toBe("$412k");
    expect(usd(45_200)).toBe("$45.2k");
    expect(usd(950)).toBe("$950");
    expect(usd(-42_800)).toBe("−$42.8k");
    expect(usd(-1_240_000)).toBe("−$1.24M");
    expect(usd(0)).toBe("$0");
    expect(usd(null)).toBe("—");
    expect(usd(-1234567, true)).toBe("−$1,234,567");
  });

  it("percent with sign, dates, durations, local money and relative times", () => {
    expect(signedPct(4.2)).toBe("+4.2%");
    expect(signedPct(-1.05)).toBe("−1.1%");
    expect(signedPct(0)).toBe("±0.0%");
    expect(signedPct(null)).toBe("—");
    expect(date("2026-12-06")).toBe("6 Dec 2026");
    expect(seconds(41)).toBe("41 s");
    expect(seconds(720)).toBe("12 min 00 s");
    expect(money(-54400, "USD")).toBe("USD −54,400.00");
    const now = new Date("2026-12-09T12:00:00Z");
    expect(ago("2026-12-09T11:57:00Z", now)).toBe("3 min ago");
    expect(ago("2026-12-07T12:00:00Z", now)).toBe("2 d ago");
    expect(ago("2026-12-09T12:05:00Z", now)).toBe("in 5 min");
  });
});
