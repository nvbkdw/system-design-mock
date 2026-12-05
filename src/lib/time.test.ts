import { describe, expect, it } from "vitest";
import { formatDate } from "./time";

describe("formatDate", () => {
  it("shows the calendar date as written, whatever the time zone", () => {
    expect(formatDate("2026-12-05")).toBe("Dec 5, 2026");
    expect(formatDate("2027-01-01")).toBe("Jan 1, 2027");
  });
});
