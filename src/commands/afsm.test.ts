import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LookupMiss, Roster, ServiceHistory } from "../cavApi.ts";
import {
	afsmReply,
	afsmSince,
	disclaimer,
	eligibleHeading,
	emptyRoster,
	noneEligible,
	rosterUnreadable,
	skipped,
} from "./afsm.ts";
import { lookupFailed } from "./milpac.ts";

const now = new Date("2026-05-15T12:00:00Z");

function history(
	records: [date: string, details: string, type?: string][],
	awards: [date: string, name: string, details: string][] = [],
): ServiceHistory {
	return {
		records: records.map(([date, recordDetails, recordType]) => ({
			recordType: recordType ?? "RECORD_TYPE_ASSIGNMENT",
			recordDetails,
			recordDate: new Date(date),
		})),
		awards: awards.map(([date, awardName, awardDetails]) => ({
			awardName,
			awardDetails,
			awardDate: new Date(date),
		})),
	};
}

const afsm = "Armed Forces Service Medal";

describe("afsmSince", () => {
	for (const [name, given, want] of [
		[
			"a year of service with no AFSM counts from its start",
			history([["2024-01-01", "Assigned S6 Operations Staff IT"]]),
			"2024-01-01",
		],
		[
			"under a year of service is not eligible",
			history([["2025-06-01", "Assigned S6 Operations Staff IT"]]),
			undefined,
		],
		[
			"a later assignment in the department keeps the first start",
			history([
				["2023-01-01", "Assigned S6 Forums Staff"],
				["2025-12-01", "Assigned S6 Operations Staff IT"],
			]),
			"2023-01-01",
		],
		[
			"an AFSM over a year old counts from the latest one",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[
					["2023-03-01", afsm, "S6"],
					["2025-03-01", afsm, "S6 Operations"],
					["2024-03-01", afsm, "S6"],
				],
			),
			"2025-03-01",
		],
		[
			"an AFSM under a year old is not eligible",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[["2025-08-01", afsm, "S6"]],
			),
			undefined,
		],
		[
			"an AFSM for another department or another medal counts nothing",
			history(
				[["2022-01-01", "Assigned S6 Operations Staff IT"]],
				[
					["2025-08-01", afsm, "S1"],
					["2025-08-01", "Armed Forces Expeditionary Medal", "S6"],
				],
			),
			"2022-01-01",
		],
		[
			"being relieved of a department position restarts service at the next one",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Relieved of Duties as S6 Forums Staff"],
				["2024-02-01", "Assigned S6 Operations Staff IT"],
			]),
			"2024-02-01",
		],
		[
			"being relieved of a position outside the department changes nothing",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				[
					"2023-01-01",
					"Relieved of Duties as Squad Leader 1/A/1-7, Assigned Trooper 1/A/1-7",
					"RECORD_TYPE_TRANSFER",
				],
			]),
			"2022-01-01",
		],
		[
			"a discharge breaks service, and a rejoin under a year ago is not eligible",
			history([
				["2020-01-01", "Assigned S6 Forums Staff"],
				["2021-01-01", "Discharged", "RECORD_TYPE_DISCHARGE"],
				["2025-09-01", "Assigned S6 Forums Staff"],
			]),
			undefined,
		],
		[
			"going on ELOA breaks service",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Placed on ELOA", "RECORD_TYPE_ELOA"],
			]),
			undefined,
		],
		[
			"retiring breaks service",
			history([
				["2022-01-01", "Assigned S6 Forums Staff"],
				["2023-01-01", "Retired", "RECORD_TYPE_DISCHARGE"],
			]),
			undefined,
		],
		[
			"records of other types count nothing",
			history([
				["2022-01-01", "Graduated S6 course", "RECORD_TYPE_GRADUATION"],
			]),
			undefined,
		],
	] as const) {
		it(name, () => {
			assert.equal(
				afsmSince(given, "S6", now)?.toISOString().slice(0, 10),
				want,
			);
		});
	}
});

type Member = Roster["profiles"][string];

function member(
	username: string,
	id: number,
	primary = "Trooper 1/A/1-7",
): Member {
	return {
		user: { username },
		uniformUrl: `https://7cav.us/data/roster_uniforms/0/${id}.jpg`,
		primary: { positionTitle: primary },
		secondaries: [{ positionTitle: "S6 Operations Staff IT" }],
	};
}

const served = (start: string) =>
	history([[start, "Assigned S6 Operations Staff IT"]]);

describe("afsmReply", () => {
	it("lists the eligible members, longest wait first, and counts the skipped", async (t) => {
		t.mock.method(process.stdout, "write", () => true);
		const roster = {
			profiles: {
				"1": member("Recent.A", 1),
				"2": member("Old.B", 2),
				// The API may add a query to the uniform URL, as it does to rank images.
				"3": {
					...member("Older.C", 3),
					uniformUrl: "https://7cav.us/data/roster_uniforms/0/3.jpg?1741365656",
				},
				"4": member("Lead.D", 4, "S6 Operations Lead"),
				"5": {
					...member("Other.E", 5),
					secondaries: [{ positionTitle: "S1 Clerk" }],
				},
				"6": member("Broken.F", 6),
				"7": member("Missing.G", 7),
				"8": { ...member("NoLink.H", 8), uniformUrl: "https://7cav.us/x.png" },
			},
		};
		const histories = new Map<string, ServiceHistory | LookupMiss>([
			["Recent.A", served("2025-12-01")],
			["Old.B", served("2024-06-01")],
			["Older.C", served("2023-01-01")],
			["Lead.D", served("2020-01-01")],
			["Other.E", served("2020-01-01")],
			["Broken.F", "unreadable"],
			["Missing.G", "not_found"],
			["NoLink.H", served("2020-01-01")],
		]);
		const fetched: string[] = [];

		const reply = await afsmReply("S6", now, {
			searchRosterByPosition: async () => roster,
			getServiceHistory: async (username) => {
				fetched.push(username);
				return histories.get(username) ?? "failed";
			},
		});

		assert.ok(reply.startsWith(`${disclaimer}\n${eligibleHeading("S6")}\n`));
		assert.ok(reply.includes("[Older.C](<https://7cav.us/rosters/profile/3>)"));
		assert.ok(reply.includes("[Old.B](<https://7cav.us/rosters/profile/2>)"));
		assert.ok(reply.indexOf("Older.C") < reply.indexOf("Old.B"));
		assert.ok(reply.includes(skipped(3)));
		for (const name of [
			"Recent.A",
			"Lead.D",
			"Other.E",
			"NoLink.H",
			"undefined",
		])
			assert.ok(!reply.includes(name), name);
		// A member who holds the department as primary, or not as secondary, is never fetched.
		assert.deepEqual(fetched.toSorted(), [
			"Broken.F",
			"Missing.G",
			"NoLink.H",
			"Old.B",
			"Older.C",
			"Recent.A",
		]);
	});

	it("says so when no one is eligible, under the disclaimer", async () => {
		const reply = await afsmReply("S6", now, {
			searchRosterByPosition: async () => ({
				profiles: { "1": member("Recent.A", 1) },
			}),
			getServiceHistory: async () => served("2025-12-01"),
		});

		assert.equal(reply, `${disclaimer}\n${noneEligible("S6")}`);
	});

	for (const [name, roster, want] of [
		["a failed roster lookup", "failed", lookupFailed],
		["an unreadable roster", "unreadable", rosterUnreadable],
		["an empty roster", { profiles: {} }, emptyRoster("S6")],
	] as const) {
		it(`answers ${name} with its own text`, async (t) => {
			t.mock.method(process.stdout, "write", () => true);

			const reply = await afsmReply("S6", now, {
				searchRosterByPosition: async () => roster,
				getServiceHistory: async () => assert.fail("no milpac is fetched"),
			});

			assert.equal(reply, want);
			assert.match(reply, /^❌ /);
		});
	}

	it("fetches milpacs in parallel, 10 at a time", async () => {
		const profiles = Object.fromEntries(
			Array.from({ length: 25 }, (_, i) => [
				String(i),
				member(`Member.${i}`, i),
			]),
		);
		let inFlight = 0;
		let peak = 0;

		await afsmReply("S6", now, {
			searchRosterByPosition: async () => ({ profiles }),
			getServiceHistory: async () => {
				peak = Math.max(peak, ++inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight--;
				return served("2025-12-01");
			},
		});

		assert.equal(peak, 10);
	});
});
