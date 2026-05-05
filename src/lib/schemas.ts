import { Schema } from "effect";

export const TripSchema = Schema.Struct({
	routeId: Schema.optional(Schema.NullishOr(Schema.String)),
	directionId: Schema.optional(Schema.NullishOr(Schema.Number)),
	startTime: Schema.optional(Schema.NullishOr(Schema.String)),
});

export const InnerVehicleSchema = Schema.Struct({
	id: Schema.optional(Schema.NullishOr(Schema.String)),
	label: Schema.optional(Schema.NullishOr(Schema.String)),
	licensePlate: Schema.optional(Schema.NullishOr(Schema.String)),
});

export const PositionSchema = Schema.Struct({
	latitude: Schema.Number,
	longitude: Schema.Number,
});

export const VehicleSchema = Schema.Struct({
	trip: Schema.optional(Schema.NullishOr(TripSchema)),
	vehicle: Schema.optional(Schema.NullishOr(InnerVehicleSchema)),
	position: PositionSchema,
	timestamp: Schema.optional(Schema.NullishOr(Schema.Number)),
});

export const RawEntitySchema = Schema.Struct({
	id: Schema.String,
	vehicle: VehicleSchema,
});

export const RawApiResponseSchema = Schema.Array(RawEntitySchema);

export type RawEntity = Schema.Schema.Type<typeof RawEntitySchema>;
