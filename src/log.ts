// logfmt lines on stdout. The host's log collector parses them, so the
// command_invoked line is a contract (docs/command-telemetry.md).

const levels = ["debug", "info", "warn", "error"] as const;
type Level = (typeof levels)[number];

const configured = levels.indexOf(
	levels.find((level) => level === process.env.LOG_LEVEL?.toLowerCase()) ??
		"info",
);

function format(value: unknown): string {
	const text =
		value instanceof Error ? (value.stack ?? value.message) : String(value);
	return text === "" || /[\s"=\\]/.test(text) ? JSON.stringify(text) : text;
}

function write(
	level: Level,
	msg: string,
	fields: Record<string, unknown> = {},
) {
	if (levels.indexOf(level) < configured) return;
	const line = Object.entries({
		time: new Date().toISOString(),
		level: level.toUpperCase(),
		msg,
		...fields,
	})
		.map(([key, value]) => `${key}=${format(value)}`)
		.join(" ");
	process.stdout.write(`${line}\n`);
}

export const log = {
	debug: (msg: string, fields?: Record<string, unknown>) =>
		write("debug", msg, fields),
	info: (msg: string, fields?: Record<string, unknown>) =>
		write("info", msg, fields),
	warn: (msg: string, fields?: Record<string, unknown>) =>
		write("warn", msg, fields),
	error: (msg: string, fields?: Record<string, unknown>) =>
		write("error", msg, fields),
};
