export const months = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(
	" ",
);

// Calendar time from `from` to `to`, as "1 year, 2 months, 3 days".
export function timeSince(from: Date, to: Date) {
	let years = to.getUTCFullYear() - from.getUTCFullYear();
	let monthCount = to.getUTCMonth() - from.getUTCMonth();
	let days = to.getUTCDate() - from.getUTCDate();
	if (days < 0) {
		monthCount--;
		// Day 0 of `to`'s month is the last day of the month before it.
		days += new Date(
			Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 0),
		).getUTCDate();
	}
	if (monthCount < 0) {
		years--;
		monthCount += 12;
	}
	const parts = (
		[
			[years, "year"],
			[monthCount, "month"],
			[days, "day"],
		] as const
	)
		.filter(([count]) => count > 0)
		.map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`);
	return parts.join(", ") || "0 days";
}
