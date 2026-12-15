import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	DiscordAPIError,
	HTTPError,
	RateLimitError,
	RESTJSONErrorCodes,
	userMention,
} from "discord.js";
import { eq, sql } from "drizzle-orm";
import {
	hubs,
	moderatorRoles,
	rankRoles,
	spawnedChannels,
} from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import { type LadderRoles, rankLadder } from "../rankLadder.ts";
import {
	buttonHint,
	categoryFull,
	channelName,
	createTempVoice,
	noOwner,
	notCreated,
	nowOwns,
	owns,
	renameHint,
	reported,
	type VoiceDiscord,
} from "./runtime.ts";

const minute = 60_000;

const apiError = (status: number, code: number, errors = {}) =>
	new DiscordAPIError(
		{ code, message: "Discord's own words", errors },
		code,
		status,
		"POST",
		"/guilds/1/channels",
		{},
	);
const serverError = () =>
	new HTTPError(500, "Server Error", "POST", "/guilds/1/channels", {});
const rateLimited = () =>
	new RateLimitError({
		global: false,
		hash: "",
		limit: 1,
		majorParameter: "1",
		method: "POST",
		retryAfter: 60_000,
		route: "/guilds/:id/channels",
		scope: "user",
		sublimitTimeout: 0,
		timeToReset: 60_000,
		url: "",
	});
const categoryCap = () =>
	apiError(400, RESTJSONErrorCodes.InvalidFormBodyOrContentType, {
		parent_id: { _errors: [{ code: "CHANNEL_PARENT_MAX_CHANNELS" }] },
	});

const ladder: LadderRoles = {
	ranks: { GEN: "gen", SGT: "sgt", PVT: "pvt" },
	discharged: "discharged",
};

type HubFields = Partial<typeof hubs.$inferInsert>;

// The runtime over a guild that behaves as discord.js's: each change reaches
// the cache first, then the event. `before` holds a step to run ahead of a
// call, which may change the guild or throw.
async function scene(t: TestContext, ...hubFields: HubFields[]) {
	const lines: { level: string; msg: string; fields?: object }[] = [];
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, (msg: string, fields?: object) =>
			lines.push({ level, msg, fields }),
		);
	const db = await testDatabase();
	const stored = await db
		.insert(hubs)
		.values(
			(hubFields.length ? hubFields : [{}]).map((fields, i) => ({
				channelId: `hub${i + 1}`,
				baseString: `Area ${i + 1}`,
				...fields,
			})),
		)
		.returning();
	await db.insert(rankRoles).values({
		ranks: ladder.ranks,
		dischargedRoleId: ladder.discharged,
		version: 1,
	});
	const channels = new Map<string, { name: string; parentId: string | null }>(
		stored.map((hub) => [
			hub.channelId,
			{ name: "Join", parentId: "category" },
		]),
	);
	channels.set("category", { name: "A/3-7", parentId: null });
	// The roles each member holds.
	const roles: Record<string, string[]> = {};
	const billets: Record<string, string[]> = {};
	// Each ownership notice, after its channel's ID.
	const notices: string[] = [];
	const offered: (readonly string[])[] = [];
	const voice = new Map<string, { channelId: string | null }>();
	const created: Parameters<VoiceDiscord["create"]>[0][] = [];
	const told: string[] = [];
	const before: {
		[Call in
			| "create"
			| "move"
			| "moveAnswer"
			| "rename"
			| "delete"
			| "lookup"]?: () => unknown;
	} = {};
	const lateMoves: (() => unknown)[] = [];
	let available = true;

	const start = async () => {
		const runtime = createTempVoice(
			db,
			{
				guild: () =>
					available
						? {
								channels: { cache: channels },
								voiceStates: { cache: voice },
								members: {
									cache: new Map(
										Object.entries(roles).map(([id, held]) => [
											id,
											{ roles: { cache: new Map(held.map((r) => [r, r])) } },
										]),
									),
								},
							}
						: undefined,
				async create(channel) {
					await before.create?.();
					created.push(channel);
					const id = `vc${created.length}`;
					channels.set(id, { name: channel.name, parentId: channel.parentId });
					return id;
				},
				async move(memberId, channelId) {
					await before.move?.();
					const event = () => s.go(memberId, channelId);
					if (s.moveEventsLate) lateMoves.push(event);
					else void event();
					await before.moveAnswer?.();
				},
				async rename(channelId, name) {
					await before.rename?.();
					const channel = channels.get(channelId);
					assert.ok(channel);
					channels.set(channelId, { ...channel, name });
				},
				async delete(channelId) {
					await before.delete?.();
					channels.delete(channelId);
					void runtime.channelDeleted(channelId);
				},
				async tell(channelId, memberId, content) {
					assert.ok(content.startsWith(userMention(memberId)));
					told.push(`${channelId} ${content}`);
				},
				async announce(channelId, content, suggestions) {
					notices.push(`${channelId} ${content}`);
					offered.push(suggestions);
				},
			},
			async (memberId) => {
				await before.lookup?.();
				return billets[memberId] ?? [];
			},
		);
		await runtime.load();
		s.runtime = runtime;
	};
	const s = {
		db,
		hubs: stored,
		channels,
		voice,
		created,
		told,
		roles,
		billets,
		notices,
		offered,
		before,
		lines,
		runtime: undefined as unknown as ReturnType<typeof createTempVoice>,
		// Discord answers a move before it sends the event.
		moveEventsLate: false,
		lateMoves,
		// A restart of the bot: only the database and the guild carry over.
		start,
		setAvailable: (value: boolean) => {
			available = value;
		},
		go(memberId: string, to: string | null) {
			const from = voice.get(memberId)?.channelId ?? null;
			voice.set(memberId, { channelId: to });
			return s.runtime.voiceChanged(memberId, from, to);
		},
		names: () => created.map((c) => c.name),
		rows: async () =>
			(await db.select().from(spawnedChannels)).map(
				(row) => `${row.channelId}:${row.number}`,
			),
		// The stored owner of each channel.
		owners: async () =>
			Object.fromEntries(
				(await db.select().from(spawnedChannels)).map((row) => [
					row.channelId,
					row.ownerId,
				]),
			),
		rename: (id: string, name = "Alpha", suggestedFor?: string) =>
			s.runtime.rename({ id, username: id }, name, suggestedFor),
		errors: () => lines.filter((l) => l.level === "error").map((l) => l.msg),
		spawned: () => [...channels.keys()].filter((id) => id.startsWith("vc")),
	};
	await start();
	return s;
}

const gate = () => Promise.withResolvers<void>();

describe("a join to a hub", () => {
	it("creates the hub's channel and moves the member in, until it empties", async (t) => {
		const s = await scene(t, {
			baseString: "Arma Voice",
			userLimit: 7,
			bitrate: 96000,
		});
		await s.go("ana", "hub1");
		const [channel] = s.created;
		assert.deepEqual(
			{ ...channel, reason: undefined },
			{
				name: "Arma Voice - 1",
				parentId: "category",
				userLimit: 7,
				bitrate: 96000,
				permissionsFrom: undefined,
				reason: undefined,
			},
		);
		assert.match(channel?.reason ?? "", /hub1.*ana/);
		assert.equal(s.voice.get("ana")?.channelId, "vc1");
		assert.deepEqual(await s.rows(), ["vc1:1"]);

		await s.go("ben", "vc1");
		await s.go("ana", null);
		assert.deepEqual(s.spawned(), ["vc1"]);
		await s.go("ben", "lobby");
		assert.deepEqual(s.spawned(), []);
		assert.deepEqual(await s.rows(), []);
		assert.deepEqual(s.errors(), []);
	});

	it("copies the permissions of a hub channel that is the permission source", async (t) => {
		const s = await scene(t, { permissionSource: "hub_channel" });
		await s.go("ana", "hub1");
		assert.equal(s.created[0]?.permissionsFrom, "hub1");
	});

	it("numbers each hub's channels from 1 and reuses a freed number", async (t) => {
		const s = await scene(t, {}, {});
		// Two creates at once still get two numbers.
		await Promise.all([s.go("ana", "hub1"), s.go("ben", "hub1")]);
		await s.go("cam", "hub2");
		assert.deepEqual(s.names(), ["Area 1 - 1", "Area 1 - 2", "Area 2 - 1"]);
		await s.go("ana", null);
		await s.go("dee", "hub1");
		// Alone in Area 1 - 2, so it is gone before the new one gets its number.
		await s.go("ben", "hub1");
		assert.deepEqual(s.names().slice(3), ["Area 1 - 1", "Area 1 - 2"]);
	});

	it("spawns nothing from a disabled hub", async (t) => {
		const s = await scene(t, { enabled: false });
		await s.go("ana", "hub1");
		assert.deepEqual(s.created, []);
		assert.deepEqual(s.told, []);
	});

	it("starts one create for a member who leaves and rejoins during it", async (t) => {
		const s = await scene(t);
		const { promise, resolve } = gate();
		s.before.create = () => promise;
		const first = s.go("ana", "hub1");
		await s.go("ana", null);
		await s.go("ana", "hub1");
		resolve();
		await first;
		assert.equal(s.created.length, 1);
		assert.equal(s.voice.get("ana")?.channelId, "vc1");
	});

	it("keeps the channel while its creator is on the way in", async (t) => {
		const s = await scene(t);
		s.moveEventsLate = true;
		await s.go("ana", "hub1");
		// Someone looks in and leaves, and the gateway reconnects, all before
		// the creator's event.
		await s.go("ben", "vc1");
		await s.go("ben", null);
		await s.runtime.guildAvailable();
		assert.deepEqual(s.spawned(), ["vc1"]);
		await s.lateMoves[0]?.();
		await s.go("ana", "hub1");
		assert.ok(!s.spawned().includes("vc1"));
	});

	it("deletes the channel of a creator who leaves before its row is written", async (t) => {
		const s = await scene(t);
		s.before.moveAnswer = () => s.go("ana", null);
		await s.go("ana", "hub1");
		assert.deepEqual(s.spawned(), []);
		assert.deepEqual(await s.rows(), []);
	});

	it("deletes the channel of a member who leaves the server", async (t) => {
		const s = await scene(t);
		await s.go("ana", "hub1");
		// discord.js drops their voice state ahead of the voice event.
		s.voice.delete("ana");
		await s.go("ana", null);
		assert.deepEqual(s.spawned(), []);
		assert.deepEqual(await s.rows(), []);
	});

	it("keeps and later deletes a channel whose row could not be written", async (t) => {
		const s = await scene(t);
		await s.db.execute(
			sql`alter table bot.spawned_channels add check (channel_id <> 'vc1')`,
		);
		await s.go("ana", "hub1");
		assert.deepEqual(s.errors(), ["spawned_channel_not_recorded"]);
		assert.deepEqual(s.spawned(), ["vc1"]);
		await s.go("ana", null);
		assert.deepEqual(s.spawned(), []);
	});
});

describe("a spawn that fails", () => {
	it("tells the member of a hub with no category, and pages nobody", async (t) => {
		const s = await scene(t);
		s.channels.set("hub1", { name: "Join", parentId: null });
		await s.go("ana", "hub1");
		assert.deepEqual(s.created, []);
		assert.equal(s.told.length, 1);
		assert.ok(s.told[0]?.includes(notCreated));
		assert.ok(!s.told[0]?.includes(reported));
		assert.deepEqual(s.errors(), []);
	});

	it("says why, and frees the number", async (t) => {
		const failures = [
			["full", categoryCap(), categoryFull],
			[
				"full",
				apiError(400, RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached),
				categoryFull,
			],
			["rate_limited", rateLimited(), reported],
			["missing_permissions", apiError(403, 50013), reported],
			["discord_error", serverError(), reported],
			["discord_error", apiError(400, 50035), reported],
		] as const;
		const s = await scene(t, ...failures.map(() => ({ baseString: "Area" })));
		for (const [i, [, error, text]] of failures.entries()) {
			s.before.create = () => Promise.reject(error);
			await s.go("ana", `hub${i + 1}`);
			assert.equal(s.told.length, i + 1);
			assert.ok(s.told[i]?.startsWith(`hub${i + 1} `));
			assert.ok(s.told[i]?.includes(text));
			s.before.create = undefined;
			await s.go("ben", `hub${i + 1}`);
			assert.equal(s.names().at(-1), "Area - 1");
		}
		// Each hub's first failure pages.
		assert.deepEqual(
			s.lines
				.filter((l) => l.level === "error")
				.map((l) => l.fields && "cause" in l.fields && l.fields.cause),
			failures.map(([cause]) => cause),
		);
	});

	it("pages once for each hub until a spawn from it succeeds", async (t) => {
		const s = await scene(t, {}, {});
		const fail = () => Promise.reject(serverError());
		s.before.create = fail;
		await s.go("ana", "hub1");
		await s.go("ben", "hub1");
		assert.equal(s.errors().length, 1);
		await s.go("cam", "hub2");
		assert.equal(s.errors().length, 2);
		s.before.create = undefined;
		await s.go("dee", "hub1");
		s.before.create = fail;
		await s.go("eli", "hub1");
		assert.equal(s.errors().length, 3);
	});

	it("deletes the channel of a member Discord did not move, and tells them", async (t) => {
		// At once, whatever the hub's delete delay.
		const s = await scene(t, { deleteDelayMinutes: 5 });
		s.before.move = () => Promise.reject(serverError());
		await s.go("ana", "hub1");
		assert.deepEqual(s.spawned(), []);
		assert.equal(s.told.length, 1);
		assert.ok(s.told[0]?.includes(reported));
		assert.equal(s.errors().length, 1);
		assert.deepEqual(await s.rows(), []);
	});

	for (const [how, step] of [
		[
			"before the move",
			{ create: (s: Awaited<ReturnType<typeof scene>>) => s.go("ana", null) },
		],
		[
			"as Discord says with 40032",
			{
				move: () => {
					throw apiError(
						400,
						RESTJSONErrorCodes.TargetUserIsNotConnectedToVoice,
					);
				},
			},
		],
		[
			"as Discord says with 10007",
			{
				move: () => {
					throw apiError(404, RESTJSONErrorCodes.UnknownMember);
				},
			},
		],
	] as const)
		it(`is no failure when the member left ${how}`, async (t) => {
			const s = await scene(t);
			if ("create" in step) s.before.create = () => step.create(s);
			else s.before.move = step.move;
			await s.go("ana", "hub1");
			assert.equal(s.created.length, 1);
			assert.deepEqual(s.spawned(), []);
			assert.deepEqual(s.told, []);
			assert.deepEqual(s.errors(), []);
		});

	it("keeps the channel when someone else got in", async (t) => {
		const s = await scene(t);
		s.before.move = async () => {
			await s.go("ben", "vc1");
			throw serverError();
		};
		await s.go("ana", "hub1");
		assert.deepEqual(s.spawned(), ["vc1"]);
		assert.deepEqual(await s.rows(), ["vc1:1"]);
		await s.go("ben", null);
		assert.deepEqual(s.spawned(), []);
	});
});

describe("a delete", () => {
	for (const [error, paged] of [
		[apiError(403, 50013), true],
		[serverError(), true],
		[rateLimited(), false],
	] as const)
		it(`keeps a channel Discord did not delete, and ${paged ? "pages" : "warns"} (${error.name})`, async (t) => {
			const s = await scene(t);
			await s.go("ana", "hub1");
			s.before.delete = () => Promise.reject(error);
			await s.go("ana", null);
			assert.deepEqual(await s.rows(), ["vc1:1"]);
			assert.equal(s.errors().length, paged ? 1 : 0);
			s.before.delete = undefined;
			await s.go("ben", "vc1");
			await s.go("ben", null);
			assert.deepEqual(s.spawned(), []);
			assert.deepEqual(await s.rows(), []);
		});

	it("forgets a channel that Discord no longer has", async (t) => {
		const s = await scene(t);
		await s.go("ana", "hub1");
		s.before.delete = () =>
			Promise.reject(apiError(404, RESTJSONErrorCodes.UnknownChannel));
		await s.go("ana", null);
		assert.deepEqual(await s.rows(), []);
		assert.deepEqual(s.errors(), []);
	});

	it("by hand frees the channel's number and row", async (t) => {
		const s = await scene(t);
		await s.go("ana", "hub1");
		s.channels.delete("vc1");
		await s.runtime.channelDeleted("vc1");
		assert.deepEqual(await s.rows(), []);
		await s.go("ana", null);
		await s.go("ana", "hub1");
		assert.deepEqual(s.names(), ["Area 1 - 1", "Area 1 - 1"]);
	});
});

describe("the delete delay", () => {
	// The delete runs off the timer, so its row goes a moment later.
	const passed = async (t: TestContext, ms: number) => {
		t.mock.timers.tick(ms);
		await new Promise((resolve) => setImmediate(resolve));
	};

	it("starts in full at each empty, and a join ends it", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await s.go("ana", "hub1");
		await s.go("ana", null);
		await passed(t, 4 * minute);
		await s.go("ben", "vc1");
		await s.go("ben", null);
		await passed(t, 5 * minute - 1);
		assert.deepEqual(s.spawned(), ["vc1"]);
		await passed(t, 1);
		assert.deepEqual(s.spawned(), []);
	});

	it("deletes nothing at its end while the guild is unavailable", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await s.go("ana", "hub1");
		await s.go("ana", null);
		s.setAvailable(false);
		await passed(t, 5 * minute);
		assert.deepEqual(s.spawned(), ["vc1"]);
		s.setAvailable(true);
		await s.runtime.guildAvailable();
		await passed(t, 5 * minute);
		assert.deepEqual(s.spawned(), []);
	});

	it("starts in full at a restart, and goes on through a reconnect", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await s.db
			.insert(spawnedChannels)
			.values({ channelId: "vc9", hubId: s.hubs[0]?.id, number: 1 });
		s.channels.set("vc9", { name: "Area 1 - 1", parentId: "category" });
		await s.start();
		await s.runtime.guildAvailable();
		await passed(t, 3 * minute);
		await s.runtime.guildAvailable();
		await passed(t, 2 * minute - 1);
		assert.deepEqual(s.spawned(), ["vc9"]);
		await passed(t, 1);
		assert.deepEqual(s.spawned(), []);
	});
});

describe("a hub a panel save changed", () => {
	// Takes the save as the panel hands it over.
	const save = (s: Awaited<ReturnType<typeof scene>>, fields: HubFields) => {
		const [hub] = s.hubs;
		assert.ok(hub);
		s.runtime.applyHub({ ...hub, ...fields } as typeof hub);
	};
	const passed = async (t: TestContext, ms: number) => {
		t.mock.timers.tick(ms);
		await new Promise((resolve) => setImmediate(resolve));
	};

	it("spawns by its new settings from the next join", async (t) => {
		const s = await scene(t);
		save(s, { enabled: false });
		await s.go("ana", "hub1");
		assert.deepEqual(s.spawned(), []);
		save(s, { baseString: "Squad" });
		await s.go("ben", "hub1");
		assert.deepEqual(s.names(), ["Squad - 1"]);
	});

	it("times the channels that wait against the new delay, from when each emptied", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await s.go("ana", "hub1");
		await s.go("ana", null);
		await passed(t, 3 * minute);
		save(s, { deleteDelayMinutes: 10 });
		await passed(t, 7 * minute - 1);
		assert.deepEqual(s.spawned(), ["vc1"]);
		save(s, { deleteDelayMinutes: 4 });
		await passed(t, 1);
		assert.deepEqual(s.spawned(), []);
	});

	it("spawns nothing once removed, and its channels go when they empty", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		const [hub] = s.hubs;
		assert.ok(hub);
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		await s.go("ana", "hub1");
		await s.go("ben", "hub1");
		await s.go("ana", null);
		// The panel removes the hub while a spawn from it is on the way.
		s.before.create = async () => {
			await s.db.delete(hubs);
			s.runtime.removeHub(hub);
		};
		await s.go("cat", "hub1");
		assert.ok((await s.rows()).includes("vc3:3"));
		await passed(t, 1);
		assert.deepEqual(s.spawned(), ["vc2", "vc3"]);
		await s.go("ben", null);
		await s.go("cat", null);
		assert.deepEqual(s.spawned(), []);
		await s.go("ana", "hub1");
		assert.deepEqual(s.spawned(), []);
		assert.deepEqual(s.errors(), []);
	});

	it("reports its live channels, and its last failure until a spawn succeeds", async (t) => {
		const s = await scene(t);
		const status = () => s.runtime.status(s.hubs[0]?.id ?? 0);
		s.before.create = () => {
			throw categoryCap();
		};
		await s.go("ana", "hub1");
		assert.equal(status().failure?.cause, "full");
		assert.equal(status().spawned, 0);
		s.before.create = undefined;
		await s.go("ben", "hub1");
		assert.deepEqual(status(), { spawned: 1, failure: undefined });
	});
});

describe("the restart sweep", () => {
	it("tracks the recorded channels that are in use and deletes the rest", async (t) => {
		const s = await scene(t);
		const hubId = s.hubs[0]?.id;
		await s.db.insert(spawnedChannels).values([
			{ channelId: "vc-used", hubId, number: 1 },
			{ channelId: "vc-empty", hubId, number: 2 },
			{ channelId: "vc-gone", hubId, number: 3 },
			// Its hub was removed.
			{ channelId: "vc-hubless", number: 1 },
		]);
		for (const id of ["vc-used", "vc-empty", "vc-hubless", "vc-by-hand"])
			s.channels.set(id, { name: id, parentId: "category" });
		s.voice.set("ana", { channelId: "vc-used" });
		await s.start();
		await s.runtime.guildAvailable();
		assert.deepEqual(s.spawned(), ["vc-used", "vc-by-hand"]);
		assert.deepEqual(await s.rows(), ["vc-used:1"]);
		await s.go("ben", "hub1");
		assert.deepEqual(s.names(), ["Area 1 - 2"]);
		await s.go("ana", null);
		assert.ok(!s.spawned().includes("vc-used"));
	});

	it("keeps the recorded numbers from a member who joins during it", async (t) => {
		const s = await scene(t);
		await s.go("ana", "hub1");
		await s.start();
		const swept = s.runtime.guildAvailable();
		await s.go("ben", "hub1");
		await swept;
		assert.deepEqual(s.names(), ["Area 1 - 1", "Area 1 - 2"]);
	});

	it("finds what changed while the gateway was away", async (t) => {
		const s = await scene(t);
		for (const member of ["ana", "ben", "cam"]) await s.go(member, "hub1");
		s.voice.set("ana", { channelId: null });
		s.channels.delete("vc2");
		await s.runtime.guildAvailable();
		assert.deepEqual(s.spawned(), ["vc3"]);
		assert.deepEqual(await s.rows(), ["vc3:3"]);
	});

	it("takes the next voice event of a member already in a hub as their join", async (t) => {
		const s = await scene(t);
		s.voice.set("ana", { channelId: "hub1" });
		await s.runtime.guildAvailable();
		assert.deepEqual(s.created, []);
		// A mute.
		await s.go("ana", "hub1");
		assert.equal(s.created.length, 1);
		await s.go("ben", "lobby");
		await s.go("ben", "lobby");
		assert.equal(s.created.length, 1);
	});

	for (const call of ["create", "move"] as const)
		it(`leaves a spawn alone that it overlaps at the ${call}`, async (t) => {
			const s = await scene(t);
			s.before[call] = async () => {
				// The new session's guild can be older than the create.
				const channel = s.channels.get("vc1");
				s.channels.delete("vc1");
				await s.runtime.guildAvailable();
				if (channel) s.channels.set("vc1", channel);
			};
			await s.go("ana", "hub1");
			await s.runtime.guildAvailable();
			assert.deepEqual(s.spawned(), ["vc1"]);
			assert.deepEqual(await s.rows(), ["vc1:1"]);
			await s.go("ana", null);
			assert.deepEqual(s.spawned(), []);
			assert.deepEqual(await s.rows(), []);
		});

	it("touches nothing while the guild is unavailable", async (t) => {
		const s = await scene(t);
		await s.go("ana", "hub1");
		await s.start();
		s.setAvailable(false);
		await s.runtime.guildAvailable();
		assert.deepEqual(s.spawned(), ["vc1"]);
		assert.deepEqual(await s.rows(), ["vc1:1"]);
		// And the next one repairs it.
		s.setAvailable(true);
		s.voice.clear();
		await s.runtime.guildAvailable();
		assert.deepEqual(s.spawned(), []);
	});
});

describe("an owner", () => {
	const notice = (memberId: string, words: string) =>
		`vc1 ${userMention(memberId)} ${words}`;

	it("is the creator if they are a Cav member, or else the first one to join", async (t) => {
		const s = await scene(t, {}, {});
		Object.assign(s.roles, {
			ana: ["sgt"],
			ben: [],
			cam: ["gen", "discharged"],
			dee: ["pvt"],
			eli: ["gen"],
		});
		await s.go("ana", "hub1");
		await s.go("ben", "hub2");
		assert.deepEqual(await s.owners(), { vc1: "ana", vc2: null });
		await s.go("cam", "vc2");
		await s.go("dee", "vc2");
		await s.go("eli", "vc2");
		assert.deepEqual(await s.owners(), { vc1: "ana", vc2: "dee" });
		assert.equal(s.notices.length, 3);
		assert.ok(s.notices[0]?.startsWith(notice("ana", owns)));
		assert.ok(s.notices[1]?.startsWith(`vc2 ${noOwner}`));
		assert.ok(s.notices[2]?.startsWith(`vc2 ${userMention("dee")} ${nowOwns}`));
	});

	it("is the first to join while the channel they left is still on its way out", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["pvt"], ben: [], cam: ["gen"] });
		await s.go("ana", "hub1");
		await s.go("ben", "hub1");
		const { promise, resolve } = gate();
		s.before.delete = () => promise;
		const hop = s.go("ana", "vc2");
		await s.go("cam", "vc2");
		resolve();
		await hop;
		assert.deepEqual(await s.owners(), { vc2: "ana" });
	});

	it("hands over for good to the most senior Cav member inside, then the lowest ID", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, {
			9: ["gen"],
			100: ["sgt", "pvt"],
			20: ["sgt"],
			3: ["pvt"],
			4: ["gen", "discharged"],
		});
		await s.go("9", "hub1");
		for (const member of ["3", "100", "20", "4"]) await s.go(member, "vc1");
		await s.go("9", null);
		assert.deepEqual(await s.owners(), { vc1: "20" });
		await s.go("9", "vc1");
		assert.deepEqual(await s.owners(), { vc1: "20" });
		assert.equal(s.notices.length, 2);
	});

	it("leaves a channel with no owner when no Cav member is left", async (t) => {
		const s = await scene(t, { deleteDelayMinutes: 5 });
		t.mock.timers.enable({ apis: ["setTimeout"] });
		Object.assign(s.roles, { ana: ["sgt"], ben: ["pvt"] });
		await s.go("ana", "hub1");
		await s.go("guest", "vc1");
		await s.go("ana", null);
		assert.deepEqual(await s.owners(), { vc1: null });
		assert.ok(s.notices.at(-1)?.startsWith(`vc1 ${noOwner}`));
		// A channel that waits out its delete delay has none either.
		await s.go("ben", "vc1");
		await s.go("guest", null);
		assert.deepEqual(await s.owners(), { vc1: "ben" });
		await s.go("ben", null);
		assert.deepEqual(await s.owners(), { vc1: null });
	});

	it("who leaves the server hands over", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["sgt"], ben: ["pvt"] });
		await s.go("ana", "hub1");
		await s.go("ben", "vc1");
		s.voice.delete("ana");
		await s.runtime.voiceChanged("ana", null, null);
		assert.deepEqual(await s.owners(), { vc1: "ben" });
	});

	it("on the way in keeps the channel from a Cav member who joins first", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["pvt"], ben: ["gen"] });
		s.before.move = () => s.go("ben", "vc1");
		await s.go("ana", "hub1");
		assert.deepEqual(await s.owners(), { vc1: "ana" });
	});

	it("is someone inside when the creator never got in", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["gen"], ben: ["pvt"] });
		s.before.move = async () => {
			await s.go("ben", "vc1");
			throw serverError();
		};
		await s.go("ana", "hub1");
		assert.deepEqual(await s.owners(), { vc1: "ben" });
		assert.ok(s.notices.every((n) => !n.includes(userMention("ana"))));
	});

	it("lasts through a restart, or hands over at it when they have left", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["pvt"], ben: ["gen"], cam: ["sgt"] });
		await s.go("ana", "hub1");
		await s.go("ben", "vc1");
		await s.go("cam", "vc1");
		await s.start();
		await s.runtime.guildAvailable();
		assert.deepEqual(await s.owners(), { vc1: "ana" });
		assert.equal(s.notices.length, 1);

		s.voice.set("ana", { channelId: null });
		await s.start();
		await s.runtime.guildAvailable();
		assert.deepEqual(await s.owners(), { vc1: "ben" });
		assert.equal(s.notices.length, 2);
	});

	it("is stored at a handover when the create's row was not", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["sgt"], ben: ["pvt"] });
		await s.go("ana", "hub1");
		await s.db
			.delete(spawnedChannels)
			.where(eq(spawnedChannels.channelId, "vc1"));
		await s.go("ben", "vc1");
		await s.go("ana", null);
		assert.deepEqual(await s.owners(), { vc1: "ben" });
	});

	it("follows a rank roles save at once", async (t) => {
		const s = await scene(t, {}, {}, {});
		Object.assign(s.roles, {
			ana: ["sgt"],
			ben: ["pvt"],
			cam: ["new"],
			dee: ["gen"],
		});
		await s.go("ana", "hub1");
		await s.go("ben", "vc1");
		await s.go("cam", "hub2");
		await s.go("dee", "hub3");
		// SGT gets another role, so ana stops counting and cam starts to.
		const saved = rankLadder({
			...ladder,
			ranks: { ...ladder.ranks, SGT: "new" },
		});
		await s.runtime.applyRankRoles(saved);
		assert.deepEqual(await s.owners(), { vc1: "ben", vc2: "cam", vc3: "dee" });
		assert.equal(s.notices.length, 5);
		// And later handovers rank by it.
		await s.go("cam", "vc1");
		await s.go("ana", "vc1");
		await s.go("ben", null);
		assert.equal((await s.owners()).vc1, "cam");
	});

	it("hears how to rename, with names from their billets, where the hub allows it", async (t) => {
		const s = await scene(t, {}, { renamingAllowed: false });
		Object.assign(s.roles, { ana: ["sgt"], ben: ["sgt"] });
		s.billets.ana = ["S6 Game Staff", "Trooper A/3-7"];
		s.billets.ben = ["Trooper A/3-7"];
		await s.go("ana", "hub1");
		await s.go("ben", "vc1");
		// Out of the hub with no renaming, ben then owns vc1.
		await s.go("ben", "hub2");
		assert.ok(s.notices[0]?.includes(renameHint));
		assert.ok(s.notices[0]?.includes(buttonHint));
		// The category, A/3-7, puts its names ahead of the first billet's.
		assert.deepEqual(s.offered[0], ["3-7 Lounge", "A/3-7 Lounge", "S6 Lounge"]);
		assert.ok(!s.notices[1]?.includes(renameHint));
		assert.deepEqual(s.offered[1], []);
	});

	it("gets no notice once the channel has changed hands again", async (t) => {
		const s = await scene(t);
		Object.assign(s.roles, { ana: ["sgt"], ben: ["pvt"], cam: ["pvt"] });
		await s.go("ana", "hub1");
		await s.go("ben", "vc1");
		await s.go("cam", "vc1");
		const { promise, resolve } = gate();
		const looking = gate();
		s.before.lookup = () => {
			looking.resolve();
			return promise;
		};
		const first = s.go("ana", null);
		await looking.promise;
		const second = s.go("ben", null);
		resolve();
		await Promise.all([first, second]);
		assert.deepEqual(await s.owners(), { vc1: "cam" });
		assert.equal(s.notices.length, 2);
		assert.ok(s.notices[1]?.startsWith(notice("cam", nowOwns)));
	});
});

describe("a rename", () => {
	it("is for the owner and the moderators, in the channel or by a button", async (t) => {
		const s = await scene(t, { moderatorRoleIds: ["mod"] });
		await s.db
			.insert(moderatorRoles)
			.values({ roleIds: ["staff"], version: 1 });
		Object.assign(s.roles, { ana: ["sgt"], mod: ["mod"], staff: ["staff"] });
		await s.go("ana", "hub1");
		await s.go("guest", "vc1");
		assert.deepEqual(await s.rename("ana"), { renamed: "Alpha" });
		assert.equal(s.channels.get("vc1")?.name, "Alpha");
		assert.deepEqual(await s.rename("guest"), {
			refused: "not_owner",
			ownerId: "ana",
		});
		assert.deepEqual(await s.rename("guest", "B", "vc1"), {
			refused: "not_owner",
			ownerId: "ana",
		});
		// The moderators are outside, and need no owner either.
		assert.deepEqual(await s.rename("mod"), { refused: "no_voice" });
		assert.deepEqual(await s.rename("mod", "Bravo", "vc1"), {
			renamed: "Bravo",
		});
		await s.go("ana", null);
		assert.deepEqual(await s.rename("guest"), {
			refused: "not_owner",
			ownerId: null,
		});
		await s.go("staff", "vc1");
		assert.deepEqual(await s.rename("staff", "Charlie"), {
			renamed: "Charlie",
		});
	});

	it("is for spawned channels only", async (t) => {
		const s = await scene(t, { enabled: false });
		await s.go("ana", "hub1");
		assert.deepEqual(await s.rename("ana"), {
			refused: "not_spawned",
			channelId: "hub1",
		});
		assert.deepEqual(await s.rename("ana", "A", "vc1"), { refused: "gone" });
	});

	it("is refused to everyone on a hub with renaming off, until the hub is removed", async (t) => {
		const s = await scene(t, {
			renamingAllowed: false,
			moderatorRoleIds: ["mod"],
		});
		Object.assign(s.roles, { ana: ["sgt"], mod: ["mod"] });
		await s.go("ana", "hub1");
		await s.go("mod", "vc1");
		await s.go("guest", "vc1");
		for (const member of ["ana", "mod", "guest"])
			assert.deepEqual(await s.rename(member), { refused: "not_allowed" });
		const [hub] = s.hubs;
		assert.ok(hub);
		s.runtime.removeHub(hub);
		assert.deepEqual(await s.rename("ana"), { renamed: "Alpha" });
	});

	it("that Discord refuses says why, and pages once for a fault on-call can fix", async (t) => {
		const s = await scene(t);
		s.roles.ana = ["sgt"];
		await s.go("ana", "hub1");
		const refusing = (err: Error) => {
			s.before.rename = () => Promise.reject(err);
			return s.rename("ana");
		};
		t.mock.timers.enable({ apis: ["Date"], now: 0 });
		assert.deepEqual(await refusing(rateLimited()), {
			refused: "rate_limited",
			until: new Date(60_000),
		});
		assert.deepEqual(await refusing(apiError(400, 50035)), {
			refused: "discord",
			cause: "discord_error",
		});
		assert.equal(s.errors().length, 0);
		for (let i = 0; i < 2; i++)
			assert.deepEqual(await refusing(apiError(403, 50013)), {
				refused: "discord",
				cause: "missing_permissions",
			});
		assert.equal(s.errors().length, 1);
		// Deleted by hand a moment ago.
		assert.deepEqual(
			await refusing(apiError(404, RESTJSONErrorCodes.UnknownChannel)),
			{ refused: "gone" },
		);
		assert.deepEqual(await s.rows(), []);
	});
});

it("cuts a long base string so the number fits Discord's limit", () => {
	const name = channelName("🚁".repeat(120), 12);
	assert.equal([...name].length, 100);
	assert.ok(name.endsWith(" - 12"));
});
