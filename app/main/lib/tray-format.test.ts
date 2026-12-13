import { describe, expect, it } from "vitest";
import { formatClockDuration, formatCompactDuration } from "./tray-format";

describe("formatClockDuration", () => {
  it("shows minutes and seconds under an hour", () => {
    expect(formatClockDuration(24 * 60 + 37)).toBe("24:37");
    expect(formatClockDuration(5 * 60 + 3)).toBe("5:03");
    expect(formatClockDuration(9)).toBe("0:09");
    expect(formatClockDuration(0)).toBe("0:00");
  });

  it("shows hours, minutes and seconds from an hour up", () => {
    expect(formatClockDuration(3600 + 5 * 60 + 12)).toBe("1:05:12");
    expect(formatClockDuration(3600)).toBe("1:00:00");
  });

  it("never shows negative time", () => {
    expect(formatClockDuration(-3)).toBe("0:00");
  });
});

describe("formatCompactDuration", () => {
  it("keeps the existing compact format", () => {
    expect(formatCompactDuration(30)).toBe("<1m");
    expect(formatCompactDuration(25 * 60 + 40)).toBe("25m");
    expect(formatCompactDuration(3600)).toBe("1h");
    expect(formatCompactDuration(3600 + 5 * 60)).toBe("1h5m");
  });
});
