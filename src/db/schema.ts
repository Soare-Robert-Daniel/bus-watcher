import {
	customType,
	index,
	integer,
	real,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";

/** Custom Drizzle type: Date ↔ UTC ISO 8601 string (e.g. "2024-05-06T11:30:00.000Z"). */
const timestampUtc = customType<{ data: Date; driverData: string }>({
	dataType: () => "text",
	toDriver(value: Date): string {
		return value.toISOString();
	},
	fromDriver(value: string): Date {
		return new Date(value);
	},
});

export const busPings = sqliteTable(
	"bus_pings",
	{
		id: integer("id").primaryKey({ autoIncrement: true }),
		entityId: text("entity_id").notNull(),
		latitude: real("latitude").notNull(),
		longitude: real("longitude").notNull(),
		routeId: text("route_id").notNull(),
		createdAt: timestampUtc("created_at").notNull(),
	},
	(table) => ({
		routeCreatedIdx: index("idx_bus_pings_route_created").on(
			table.routeId,
			table.createdAt,
		),
		entityCreatedIdx: index("idx_bus_pings_entity_created").on(
			table.entityId,
			table.createdAt,
		),
	}),
);

export type BusPingRow = typeof busPings.$inferSelect;
export type NewBusPingRow = typeof busPings.$inferInsert;
