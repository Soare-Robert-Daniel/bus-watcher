export const BusDirection = {
	Outbound: "outbound",
	Inbound: "inbound",
	Stationary: "stationary",
	Unknown: "unknown",
} as const;

export type BusDirection = (typeof BusDirection)[keyof typeof BusDirection];

export interface BusPosition {
	id: string;
	label: string;
	licensePlate: string;
	latitude: number;
	longitude: number;
	routeId: string;
	directionId?: number;
	startTime?: string;
}

export interface SpeedHistoryEntry {
	projectedKm: number;
	/** Unix ms */
	timestamp: number;
}

export interface BusMotionState {
	entityId: string;
	routeId: string;
	lat: number;
	lng: number;
	/** Unix ms of latest update */
	lastUpdated: number;
	/** Unix ms when the bus last moved >= MIN_MOVEMENT_KM */
	lastMovedAt: number;
	projectedKm?: number;
	computedDirectionId?: number;
	/** Whether direction was inferred (true) or provided by upstream (false) */
	directionComputed?: boolean;
	speedHistory: SpeedHistoryEntry[];
	/** Cached label & licensePlate from latest upstream payload */
	label?: string;
	licensePlate?: string;
	startTime?: string;
}

export interface EnrichedBusPosition {
	id: string;
	label?: string;
	licensePlate?: string;
	latitude: number;
	longitude: number;
	/** ISO 8601 with offset, server-assigned */
	timestamp: string;
	routeId: string;
	direction: BusDirection;
	/** Whether direction was inferred from movement (true) or provided by upstream (false). Only meaningful when direction is "outbound" or "inbound". */
	directionComputed: boolean;
	startTime?: string;
	projectedKm: number | null;
	remainingDistanceKm: number | null;
	avgSpeedKmH: number | null;
	speedProgress: number;
	etaMinutes: number | null;
}

export interface EnrichedBusResponse {
	buses: EnrichedBusPosition[];
	/** ISO 8601 with offset */
	fetchedAt: string;
}

export interface RouteGeometry {
	routeId: string;
	/** Canonical-direction coordinates [lng, lat][] */
	canonicalCoords: number[][];
	totalLengthKm: number;
}
