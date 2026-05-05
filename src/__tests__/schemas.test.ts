import { describe, expect, it } from "bun:test";
import { Schema } from "effect";
import { RawApiResponseSchema } from "../lib/schemas.ts";

describe("RawApiResponseSchema", () => {
	it("should decode a valid upstream payload", () => {
		const payload = [
			{
				id: "V123",
				vehicle: {
					trip: {
						routeId: "PV1_418",
						directionId: 0,
						startTime: "08:00:00",
					},
					vehicle: {
						id: "bus-1",
						label: "Bus 1",
						licensePlate: "AB-123-CD",
					},
					position: {
						latitude: 46.77,
						longitude: 23.59,
					},
					timestamp: 1715000000,
				},
			},
		];

		const result = Schema.decodeUnknown(RawApiResponseSchema)(payload);
		expect(result).toBeDefined();
	});

	it("should decode with optional/nullish fields missing", () => {
		const payload = [
			{
				id: "V456",
				vehicle: {
					position: {
						latitude: 46.77,
						longitude: 23.59,
					},
				},
			},
		];

		const result = Schema.decodeUnknown(RawApiResponseSchema)(payload);
		expect(result).toBeDefined();
	});

	it("should reject missing required fields (id)", () => {
		const payload = [
			{
				vehicle: {
					position: {
						latitude: 46.77,
						longitude: 23.59,
					},
				},
			},
		];

		expect(() =>
			Schema.decodeUnknownSync(RawApiResponseSchema)(payload),
		).toThrow();
	});

	it("should reject wrong field types (latitude as string)", () => {
		const payload = [
			{
				id: "V789",
				vehicle: {
					position: {
						latitude: "not-a-number",
						longitude: 23.59,
					},
				},
			},
		];

		expect(() =>
			Schema.decodeUnknownSync(RawApiResponseSchema)(payload),
		).toThrow();
	});

	it("should accept nullish values for optional fields", () => {
		const payload = [
			{
				id: "V000",
				vehicle: {
					trip: null,
					vehicle: null,
					position: {
						latitude: 46.77,
						longitude: 23.59,
					},
					timestamp: null,
				},
			},
		];

		const result = Schema.decodeUnknown(RawApiResponseSchema)(payload);
		expect(result).toBeDefined();
	});
});
