import { describe, expect, it } from "bun:test";
import { toOffsetISO } from "../lib/time.ts";

describe("toOffsetISO", () => {
	it("should produce ISO 8601 with offset for Europe/Bucharest", () => {
		// 2024-05-06T11:30:00.000Z is 14:30 in Bucharest (UTC+3, DST)
		const date = new Date("2024-05-06T11:30:00.000Z");
		const result = toOffsetISO(date, "Europe/Bucharest");
		expect(result).toBe("2024-05-06T14:30:00.000+03:00");
	});

	it("should fall back to UTC ISO string when no timezone given", () => {
		const date = new Date("2024-05-06T11:30:00.000Z");
		const result = toOffsetISO(date);
		expect(result).toBe("2024-05-06T11:30:00.000Z");
	});

	it("should handle midnight crossing in Europe/London (winter, UTC+0)", () => {
		const date = new Date("2024-01-15T23:59:59.999Z");
		const result = toOffsetISO(date, "Europe/London");
		expect(result).toContain("2024-01-15T23:59:59.999+00:00");
	});

	it("should handle negative UTC offset (America/New_York winter)", () => {
		const date = new Date("2024-01-15T15:00:00.000Z");
		const result = toOffsetISO(date, "America/New_York");
		expect(result).toContain("2024-01-15T10:00:00.000-05:00");
	});

	it("should use default Date when no date argument provided", () => {
		const result = toOffsetISO(undefined, "UTC");
		// Should be a valid ISO string — just verify the format
		expect(result).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/,
		);
	});
});
