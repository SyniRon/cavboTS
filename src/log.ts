import { inspect } from "node:util";
import { captureException, captureMessage, withScope } from "@sentry/node";

// logfmt lines on stdout. The host's log collector parses them, so the
// command_invoked line is a contract (docs/command-telemetry.md). An ERROR
// line also goes to Sentry (src/sentry.ts), so an expected failure is a WARN.

const levels = ["debug", "info", "warn", "error"] as const;
type Level = (typeof levels)[number];

// The line's own keys are not fields, so a field cannot replace the msg marker.
type Fields = Record<string, unknown> & {
	time?: never;
	level?: never;
	msg?: never;
};

const configured = levels.indexOf(
	levels.find((level) => level === process.env.LOG_LEVEL?.toLowerCase()) ??
		"info",
);

// Runs in catch paths, so it must not throw on circular or bigint values. An
// Error logs its stack alone, and depth 0 hides nested ones: an Error's own
// properties can hold a URL with an interaction token.
function format(value: unknown): string {
	const text =
		value instanceof Error
			? (value.stack ?? value.message)
			: typeof value === "object" && value !== null
				? inspect(value, {
						breakLength: Infinity,
						compact: true,
						depth: 0,
						customInspect: false,
					})
				: String(value);
	return text === "" || /[\s"=\\]/.test(text) ? JSON.stringify(text) : text;
}

function write(level: Level, msg: string, fields: Fields = {}) {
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

// A no-op until sentry.ts has initialized Sentry. One issue per msg and stack;
// command is a tag, so failures filter by command. An err that is no Error
// has no stack, so it goes with the other fields.
function report(msg: string, fields: Fields = {}) {
	const { err, ...rest } = fields;
	withScope((scope) => {
		scope.setTag("msg", msg);
		if (typeof fields.command === "string")
			scope.setTag("command", fields.command);
		scope.setFingerprint(["{{ default }}", msg]);
		if (err instanceof Error) {
			scope.setExtras(rest);
			captureException(err);
		} else {
			scope.setExtras(fields);
			captureMessage(msg, "error");
		}
	});
}

export const log = {
	debug: (msg: string, fields?: Fields) => write("debug", msg, fields),
	info: (msg: string, fields?: Fields) => write("info", msg, fields),
	warn: (msg: string, fields?: Fields) => write("warn", msg, fields),
	error: (msg: string, fields?: Fields) => {
		write("error", msg, fields);
		report(msg, fields);
	},
};
