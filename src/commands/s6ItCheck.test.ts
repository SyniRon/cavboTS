import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Roster } from "../cavApi.ts";
import { log } from "../log.ts";
import { lookupFailed, timeSince } from "./milpac.ts";
import {
	eligibleHeading,
	emptyRoster,
	noAssignment,
	s6ItCheck,
	skippedNote,
} from "./s6ItCheck.ts";

// The six-month cutoff falls at 2025-11-15T12:00Z.
const now = new Date("2026-05-15T12:00:00Z");

type Member = {
	username: string;
	primary?: string;
	secondaries?: readonly string[];
	// [date, details, type]. The type defaults to an assignment.
	records?: readonly (readonly [string, string, string?])[];
	uniformId?: string;
};

// A milpac as the 7Cav API sends it.
function wire(member: Member) {
	return {
		user: { userId: "1", username: member.username },
		consoleGamertag: "",
		rank: {
			rankShort: "PFC",
			rankFull: "Private First Class",
			rankImageUrl: "",
		},
		realName: member.username,
		uniformUrl: `https://7cav.us/data/roster_uniforms/0/${member.uniformId ?? "1"}.jpg`,
		roster: "ROSTER_TYPE_COMBAT",
		primary: { positionTitle: member.primary ?? "Trooper 3/2/A/1-7" },
		secondaries: (member.secondaries ?? []).map((positionTitle) => ({
			positionTitle,
		})),
		records: (member.records ?? []).map(
			([recordDate, recordDetails, recordType]) => ({
				recordDate,
				recordDetails,
				recordType: recordType ?? "RECORD_TYPE_ASSIGNMENT",
			}),
		),
		joinDate: "2023-01-15",
		promotionDate: "",
	};
}

const delay = () => new Promise((resolve) => setTimeout(resolve, 5));

// Serves `roster` from the position search and each member's milpac by
// username. A member mapped to a Response gets that Response instead.
// Returns the peak number of milpac fetches in flight.
function serve(
	t: TestContext,
	roster: Response | (Member | [string, () => Response])[],
) {
	// Muting stdout would hide the test runner's own reports, which a slow test lets through.
	for (const level of ["info", "error"] as const)
		t.mock.method(log, level, () => {});
	const milpacs = new Map<string, () => Response>();
	const profiles: Roster["profiles"] = {};
	if (Array.isArray(roster))
		roster.forEach((entry, i) => {
			const [username, answer] = Array.isArray(entry)
				? entry
				: [entry.username, () => Response.json(wire(entry))];
			milpacs.set(username, answer);
			profiles[String(i)] = {
				user: { username },
				uniformUrl: "",
				primary: { positionTitle: "" },
				secondaries: [],
			};
		});

	const flight = { now: 0, peak: 0 };
	t.mock.method(globalThis, "fetch", async (url: string) => {
		const path = new URL(url).pathname;
		if (path === "/api/v1/milpacs/position/search/S6")
			return roster instanceof Response ? roster : Response.json({ profiles });
		const username = decodeURIComponent(
			path.replace("/api/v1/milpacs/profile/username/", ""),
		);
		flight.peak = Math.max(flight.peak, ++flight.now);
		await delay();
		flight.now--;
		return milpacs.get(username)?.() ?? new Response(null, { status: 404 });
	});
	return flight;
}

// The member names the reply lists as eligible, in order.
const listed = (reply: string) =>
	reply
		.split("\n")
		.slice(1)
		.filter((line) => !line.startsWith(skippedNote))
		.map((line) => /^\[?([^\]( ]+)/.exec(line)?.[1]);

describe("s6ItCheck", () => {
	it("lists an S6 IT member of six months with a link, the position and the time", async (t) => {
		serve(t, [
			{
				username: "Test.A",
				secondaries: ["S6 Operations Staff IT"],
				records: [["2024-06-01", "Assigned S6 Operations Staff IT"]],
				uniformId: "144",
			},
		]);

		const reply = await s6ItCheck(now);

		const [heading, line] = reply.split("\n");
		assert.equal(heading, eligibleHeading);
		assert.ok(
			line?.includes("[Test.A](<https://7cav.us/rosters/profile/144>)"),
		);
		assert.ok(line?.includes("S6 Operations Staff IT"));
		assert.ok(line?.includes(timeSince(new Date("2024-06-01"), now)));
	});

	for (const [name, member, eligible] of [
		[
			"the primary position counts",
			{
				primary: "S6 Game Staff IT",
				records: [["2024-06-01", "Assigned S6 Game Staff IT"]],
			},
			true,
		],
		[
			"six months to the day is eligible",
			{
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-11-15", "Assigned S6 Forums Staff IT"]],
			},
			true,
		],
		[
			"a day short of six months is not",
			{
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-11-16", "Assigned S6 Forums Staff IT"]],
			},
			false,
		],
		[
			"the latest assignment to the position is the one that counts",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					["2024-01-01", "Assigned S6 Game Staff IT"],
					["2026-04-01", "Assigned S6 Game Staff IT"],
				],
			},
			false,
		],
		[
			"a transfer dates the position",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					[
						"2024-01-01",
						"Transferred to S6 Game Staff IT",
						"RECORD_TYPE_TRANSFER",
					],
				],
			},
			true,
		],
		[
			"other record types do not date the position",
			{
				secondaries: ["S6 Game Staff IT"],
				records: [
					["2024-01-01", "Assigned S6 Game Staff IT"],
					["2026-04-01", "S6 Game Staff IT ribbon", "RECORD_TYPE_AWARD"],
				],
			},
			true,
		],
		[
			"a plural title matches a singular record, in any case",
			{
				secondaries: ["S6 IT SPECIALISTS"],
				records: [["2024-06-01", "assigned  s6 it specialist"]],
			},
			true,
		],
		[
			"IT outside S6 does not count",
			{
				primary: "S2 Investigator IT",
				records: [["2024-06-01", "Assigned S2 Investigator IT"]],
			},
			false,
		],
		[
			"S6 without IT does not count",
			{
				primary: "S6 Forums Staff",
				records: [["2024-06-01", "Assigned S6 Forums Staff"]],
			},
			false,
		],
	] as const) {
		it(name, async (t) => {
			serve(t, [{ username: "Test.A", ...member }]);

			const reply = await s6ItCheck(now);

			assert.deepEqual(listed(reply), eligible ? ["Test.A"] : []);
			// A record dated the position. Without one, the member shows anyway.
			assert.ok(!reply.includes(noAssignment));
		});
	}

	it("lists the oldest first, a position with no record last, and each position on its own line", async (t) => {
		serve(t, [
			{ username: "Test.Unknown", secondaries: ["S6 Operations Staff IT"] },
			{
				username: "Test.Recent",
				secondaries: ["S6 Forums Staff IT"],
				records: [["2025-06-01", "Assigned S6 Forums Staff IT"]],
			},
			{
				username: "Test.Both",
				primary: "S6 Game Staff IT",
				secondaries: ["S6 Development Staff IT"],
				records: [
					["2024-06-01", "Assigned S6 Game Staff IT"],
					["2025-01-01", "Assigned S6 Development Staff IT"],
				],
			},
		]);

		const reply = await s6ItCheck(now);

		assert.deepEqual(listed(reply), [
			"Test.Both",
			"Test.Both",
			"Test.Recent",
			"Test.Unknown",
		]);
		assert.ok(reply.split("\n").at(-1)?.endsWith(noAssignment));
	});

	it("names the members whose milpac the API could not give, and lists the rest", async (t) => {
		serve(t, [
			["Test.Missing", () => new Response(null, { status: 404 })],
			["Test.Down", () => new Response(null, { status: 500 })],
			[
				"Test.Garbled",
				() => Response.json({ user: { username: "Test.Garbled" } }),
			],
			{
				username: "Test.A",
				secondaries: ["S6 Operations Staff IT"],
				records: [["2024-06-01", "Assigned S6 Operations Staff IT"]],
			},
		]);

		const reply = await s6ItCheck(now);

		assert.deepEqual(listed(reply), ["Test.A"]);
		const note = reply.split("\n").at(-1) ?? "";
		assert.ok(note.startsWith(skippedNote));
		for (const name of ["Test.Missing", "Test.Down", "Test.Garbled"])
			assert.ok(note.includes(name), name);
	});

	for (const [name, roster, want] of [
		[
			"a roster the API fails to give",
			new Response(null, { status: 500 }),
			lookupFailed,
		],
		[
			"a roster the bot can't read",
			Response.json({ profiles: [1] }),
			lookupFailed,
		],
		["a roster with no members", Response.json({ profiles: {} }), emptyRoster],
		[
			"a roster search that finds nothing",
			new Response(null, { status: 404 }),
			emptyRoster,
		],
	] as const) {
		it(`answers ${name} with its own text`, async (t) => {
			serve(t, roster);

			assert.equal(await s6ItCheck(now), want);
		});
	}

	it("fetches milpacs side by side, ten at most", async (t) => {
		const flight = serve(
			t,
			Array.from({ length: 25 }, (_, i) => ({ username: `Test.${i}` })),
		);

		await s6ItCheck(now);

		assert.equal(flight.peak, 10);
	});
});
