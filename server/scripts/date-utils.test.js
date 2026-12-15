import test from "node:test";
import assert from "node:assert/strict";
import { formatLocalDateInput, isValidDateInput } from "../src/date-utils.js";

test("formats a calendar date using local date components", () => {
  assert.equal(formatLocalDateInput(new Date(2026, 11, 16, 0, 15)), "2026-12-16");
});

test("accepts valid calendar dates including leap days", () => {
  assert.equal(isValidDateInput("2024-02-29"), true);
  assert.equal(isValidDateInput("0001-01-01"), true);
  assert.equal(isValidDateInput("2026-12-16"), true);
});

test("rejects impossible dates that match the date input shape", () => {
  for (const value of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00", "2026-2-01", "0000-02-29"]) {
    assert.equal(isValidDateInput(value), false, value);
  }
});
