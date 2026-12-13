import moment from "moment";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("electron-log", () => ({ default: { info: vi.fn() } }));
vi.mock("./store", () => ({}));

let sessions: typeof import("./sessions.js");

beforeAll(async () => {
  sessions = await import("./sessions.js");
});

const now = moment("2026-08-24T10:00:00");
const today = "2026-08-24";

describe("session counting", () => {
  it("advances the count after a short break", () => {
    expect(
      sessions.nextSessionState({ count: 2, date: today }, "short", 4, now),
    ).toEqual({ count: 3, date: today });
  });

  it("starts over at 1 after a long break", () => {
    expect(
      sessions.nextSessionState({ count: 4, date: today }, "long", 4, now),
    ).toEqual({ count: 1, date: today });
  });

  it("keeps the long break due after a short break in the last session", () => {
    expect(
      sessions.nextSessionState({ count: 4, date: today }, "short", 4, now),
    ).toEqual({ count: 4, date: today });
  });

  it("starts over at 1 on a new day", () => {
    const yesterday = { count: 3, date: "2026-08-23" };
    expect(sessions.currentSessionCount(yesterday, now)).toBe(1);
    expect(sessions.nextSessionState(yesterday, "short", 4, now)).toEqual({
      count: 2,
      date: today,
    });
  });
});
