import assert from "node:assert/strict";
import {
	afterEach,
	beforeEach,
	describe,
	it,
	mock,
	type TestContext,
} from "node:test";
import { createGatewayWatch } from "./gatewayWatch.ts";
import { log } from "./log.ts";

const minute = 60_000;

describe("gateway watch", () => {
	beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
	afterEach(() => mock.timers.reset());

	// Mocks log, not stdout: the test runner reads its results from stdout.
	function capture(t: TestContext) {
		const lines: string[] = [];
		for (const level of ["info", "error"] as const)
			t.mock.method(log, level, (msg: string) => lines.push(msg));
		return lines;
	}

	it("pages once for an outage that lasts a minute, however long it goes on", (t) => {
		const lines = capture(t);
		const watch = createGatewayWatch();
		watch.offline();
		mock.timers.tick(minute - 1);
		assert.deepEqual(lines, []);
		mock.timers.tick(1);
		watch.offline();
		mock.timers.tick(10 * minute);
		assert.deepEqual(lines, ["gateway_offline"]);
		watch.online();
		assert.deepEqual(lines, ["gateway_offline", "gateway_back_online"]);
	});

	it("sends nothing for an outage that ends sooner", (t) => {
		const lines = capture(t);
		const watch = createGatewayWatch();
		watch.offline();
		mock.timers.tick(minute - 1);
		watch.online();
		mock.timers.tick(minute);
		assert.deepEqual(lines, []);
	});

	it("times an outage from its start, not from each failed reconnect", (t) => {
		const lines = capture(t);
		const watch = createGatewayWatch();
		watch.offline();
		mock.timers.tick(minute / 2);
		watch.offline();
		mock.timers.tick(minute / 2);
		assert.deepEqual(lines, ["gateway_offline"]);
	});
});
