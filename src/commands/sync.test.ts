import assert from "node:assert/strict";
import { afterEach, beforeEach, it, mock } from "node:test";
import { log } from "../log.ts";
import { retrySync } from "./sync.ts";

const minute = 60_000;

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

it("retries the sync, doubling the wait up to the most, until Discord takes the overwrite", async (t) => {
	// The level is the contract: only the first failure pages through Sentry.
	const levels: string[] = [];
	for (const level of ["warn", "error"] as const)
		t.mock.method(log, level, () => levels.push(level));

	const triedAt: number[] = [];
	let now = 0;
	const done = retrySync(
		async () => {
			triedAt.push(now);
			if (triedAt.length < 6) throw new Error("503");
		},
		minute,
		8 * minute,
	);
	for (; now < 40; now++) {
		await new Promise(setImmediate);
		mock.timers.tick(minute);
	}
	await done;

	assert.deepEqual(triedAt, [0, 1, 3, 7, 15, 23]);
	assert.deepEqual(levels, ["error", "warn", "warn", "warn", "warn"]);
});
