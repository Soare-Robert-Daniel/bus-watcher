/**
 * Convert a Date into an ISO 8601 string with the given IANA timezone offset,
 * e.g. "2024-05-06T14:30:00.000+03:00". Used for API responses only —
 * the DB stores pure UTC via Drizzle's custom type.
 */
export function toOffsetISO(
	date: Date = new Date(),
	timeZone?: string,
): string {
	if (!timeZone) {
		return date.toISOString();
	}

	const dtf = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		fractionalSecondDigits: 3,
		hour12: false,
	});

	const parts = dtf.formatToParts(date);
	const get = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "00";

	const year = get("year");
	const month = get("month");
	const day = get("day");
	let hour = get("hour");
	if (hour === "24") hour = "00";
	const minute = get("minute");
	const second = get("second");
	const ms = get("fractionalSecond").padEnd(3, "0");

	const offsetMinutes = getTimeZoneOffsetMinutes(date, timeZone);
	const sign = offsetMinutes >= 0 ? "+" : "-";
	const abs = Math.abs(offsetMinutes);
	const offH = String(Math.floor(abs / 60)).padStart(2, "0");
	const offM = String(abs % 60).padStart(2, "0");

	return `${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}${sign}${offH}:${offM}`;
}

function getTimeZoneOffsetMinutes(date: Date, timeZone: string): number {
	const dtf = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	});
	const parts = dtf.formatToParts(date);
	const get = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((p) => p.type === type)?.value);

	let hour = get("hour");
	if (hour === 24) hour = 0;
	const asUTC = Date.UTC(
		get("year"),
		get("month") - 1,
		get("day"),
		hour,
		get("minute"),
		get("second"),
	);
	return Math.round((asUTC - date.getTime()) / 60000);
}
