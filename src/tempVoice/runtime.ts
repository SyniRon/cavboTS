import {
	DiscordAPIError,
	RateLimitError,
	RESTJSONErrorCodes,
	userMention,
} from "discord.js";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import { hubs as hubsTable, spawnedChannels } from "../db/schema.ts";
import { log } from "../log.ts";
import { type RankLadder, readRankLadder } from "../rankLadder.ts";
import { moderatorRoles, readRoleSet } from "../roleSet.ts";
import { suggestNames } from "./names.ts";

// Temporary voice channels (GLOSSARY.md): a join to a hub creates a spawned
// channel and moves the member into it, and an empty one is deleted. While it
// lives it has an owner, by the handover rule, who may rename it.
//
// discord.js puts each gateway event in its cache and then emits it, in
// order. So the cache is the one record of who is where, and each decision
// made after an await reads it again.

// What the bot reads of a guild, in the shape of discord.js's Guild.
export type VoiceGuild = {
	channels: {
		cache: ReadonlyMap<string, { name: string; parentId: string | null }>;
	};
	voiceStates: { cache: ReadonlyMap<string, { channelId: string | null }> };
	// Holds at least every member in voice.
	members: {
		cache: ReadonlyMap<
			string,
			{ roles: { cache: ReadonlyMap<string, unknown> } }
		>;
	};
};

export type VoiceDiscord = {
	// Undefined while the guild is unavailable, when the cache confirms nothing.
	guild(): VoiceGuild | undefined;
	// Returns the new channel's ID, with the channel in the cache. With no
	// permissionsFrom, Discord copies the category's permissions.
	create(channel: {
		name: string;
		parentId: string;
		userLimit: number;
		bitrate: number;
		permissionsFrom?: string;
		reason: string;
	}): Promise<string>;
	move(memberId: string, channelId: string): Promise<unknown>;
	rename(channelId: string, name: string, reason: string): Promise<unknown>;
	delete(channelId: string, reason: string): Promise<unknown>;
	// Posts in a channel's text chat, pinging this member alone.
	tell(channelId: string, memberId: string, content: string): Promise<unknown>;
	// Posts in a channel's text chat, pinging nobody, with a button for each
	// suggested name.
	announce(
		channelId: string,
		content: string,
		suggestions: readonly string[],
	): Promise<unknown>;
};

export type Hub = typeof hubsTable.$inferSelect;

type SpawnedChannel = {
	hubId: number | null;
	number: number;
	ownerId: string | null;
	// The member the bot is moving in, from the create until a voice event
	// shows them inside. Meanwhile the channel counts as neither empty nor gone,
	// since Discord's answer to a call can come before the event it causes.
	arriving?: string;
	// Its hub's delete delay, while the channel is empty.
	wait?: { emptiedAt: number; timer: NodeJS.Timeout };
	deleting?: boolean;
};

// Why a hub's spawn failed, as the log names it.
export type SpawnFailure =
	| "no_category"
	| "full"
	| "rate_limited"
	| "missing_permissions"
	| "discord_error"
	| "move_failed";

export const categoryFull = "this category is full";
export const notCreated = "Cavbot could not create your channel.";
export const reported = "The error has been reported to S6.";

function failureText(memberId: string, cause: SpawnFailure) {
	const who = userMention(memberId);
	switch (cause) {
		case "full":
			return `${who} ${categoryFull}. Wait for a channel to empty, then join again.`;
		// The bot's own refusal, which reaches nobody at S6.
		case "no_category":
			return `${who} ${notCreated}`;
		default:
			return `${who} ${notCreated} ${reported}`;
	}
}

export const noOwner = "This channel has no owner";
export const owns = "owns this channel";
export const nowOwns = "now owns this channel";
export const renameHint = "can rename it with /voice-rename";
export const buttonHint = "or a button below";

// The ownership notice (GLOSSARY.md), at the channel's create or a handover.
function ownershipNotice(
	event: "create" | "handover",
	ownerId: string | null,
	renamingAllowed: boolean,
	suggests: boolean,
) {
	if (!ownerId)
		return event === "create"
			? `${noOwner}. The first Cav member to join it becomes the owner.`
			: `${noOwner} now.`;
	const line = `${userMention(ownerId)} ${event === "create" ? owns : nowOwns}`;
	if (!renamingAllowed) return `${line}.`;
	return `${line} and ${renameHint}${suggests ? ` ${buttonHint}` : ""}.`;
}

// Why a rename was refused, which /voice-rename words.
export type RenameRefusal =
	| { refused: "no_voice" | "not_allowed" | "gone" }
	| { refused: "not_spawned"; channelId: string }
	| { refused: "not_owner"; ownerId: string | null }
	| { refused: "rate_limited"; until: Date }
	| { refused: "discord"; cause: SpawnFailure };

const codeOf = (err: unknown) =>
	err instanceof DiscordAPIError ? err.code : undefined;

// Discord has no error code for a category that holds its 50 channels. It
// answers Invalid Form Body, with this code under parent_id.
const categoryCap = "CHANNEL_PARENT_MAX_CHANNELS";

export function createFailure(err: unknown): SpawnFailure {
	if (err instanceof RateLimitError) return "rate_limited";
	if (!(err instanceof DiscordAPIError)) return "discord_error";
	if (
		err.code === RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached ||
		JSON.stringify(err.rawError).includes(categoryCap)
	)
		return "full";
	return err.status === 403 ? "missing_permissions" : "discord_error";
}

// Discord can hear of a leave before the cache does. Then it refuses the
// move, and the spawn ends as any leave does.
const memberLeft = (err: unknown) => {
	const code = codeOf(err);
	return (
		code === RESTJSONErrorCodes.TargetUserIsNotConnectedToVoice ||
		code === RESTJSONErrorCodes.UnknownMember
	);
};

// A rate limit, or a 4xx other than 403, is no fault on-call can fix.
const changeFault = (err: unknown) =>
	!(err instanceof RateLimitError) &&
	!(err instanceof DiscordAPIError && err.status !== 403);

const nameLimit = 100;

// "<base string> - <number>", with the base string cut to fit Discord's limit.
export function channelName(baseString: string, number: number) {
	const suffix = ` - ${number}`;
	return [...baseString].slice(0, nameLimit - suffix.length).join("") + suffix;
}

// User IDs in number order. A shorter ID is a lower number.
const byUserId = (a: string, b: string) =>
	a.length - b.length || (a < b ? -1 : 1);

export function createTempVoice(
	db: Database,
	discord: VoiceDiscord,
	// A member's position titles, or none when their milpac can't be read.
	billetsOf: (memberId: string) => Promise<string[]>,
) {
	// By hub channel ID.
	const hubs = new Map<string, Hub>();
	// Every spawned channel the bot tracks, by channel ID.
	const channels = new Map<string, SpawnedChannel>();
	let ladder: RankLadder;
	// The hub joins with a create or a move in progress. Each holds its number,
	// and a member's further joins of that hub do nothing until it ends.
	const spawning = new Set<{
		hubId: number;
		memberId: string;
		number: number;
	}>();
	// The members in a hub when the guild arrived. Their join was not seen, so
	// their next voice event in that hub counts as one.
	let unseenJoins = new Set<string>();
	// Each hub's last spawn failure, until a spawn from it succeeds.
	const lastFailure = new Map<number, { at: Date; cause: SpawnFailure }>();
	// The hubs whose last create, delete or rename failed. Only the first failure of a
	// streak is an ERROR, so a hub that stays broken pages once.
	const failing = {
		create: new Set<number | null>(),
		delete: new Set<number | null>(),
		rename: new Set<number | null>(),
	};

	function logFailure(
		what: keyof typeof failing,
		hubId: number | null,
		fields: Record<string, unknown>,
	) {
		const level = failing[what].has(hubId) ? "warn" : "error";
		failing[what].add(hubId);
		log[level](`spawned_channel_${what}_failed`, { hub_id: hubId, ...fields });
	}

	// Logs a change to a channel that Discord refused.
	function changeRefused(
		what: "delete" | "rename",
		channelId: string,
		hubId: number | null,
		err: unknown,
	) {
		if (changeFault(err))
			logFailure(what, hubId, { channel_id: channelId, err });
		else
			log.warn(`spawned_channel_${what}_refused`, {
				channel_id: channelId,
				hub_id: hubId,
				err,
			});
	}

	const hubById = (id: number | null) =>
		hubs.values().find((hub) => hub.id === id);

	const inChannel = (memberId: string, channelId: string) =>
		discord.guild()?.voiceStates.cache.get(memberId)?.channelId === channelId;

	// Undefined while the guild is unavailable, which never reads as empty.
	const occupied = (channelId: string) =>
		discord
			.guild()
			?.voiceStates.cache.values()
			.some((state) => state.channelId === channelId);

	// The smallest number that no channel of the hub has.
	function nextNumber(hubId: number) {
		const used = new Set(
			[...channels.values(), ...spawning]
				.filter((c) => c.hubId === hubId)
				.map((c) => c.number),
		);
		let number = 1;
		while (used.has(number)) number++;
		return number;
	}

	// The row writes run one at a time, in order, so the last owner is the one
	// stored, and a deleted channel's row never comes back.
	let lastWrite = Promise.resolve();
	const inTurn = (write: () => Promise<void>) => {
		lastWrite = lastWrite.then(write);
		return lastWrite;
	};

	// A row that stays goes after the next restart, whose sweep finds its channel
	// gone.
	const deleteRow = (channelId: string) =>
		inTurn(async () => {
			try {
				await db
					.delete(spawnedChannels)
					.where(eq(spawnedChannels.channelId, channelId));
			} catch (err) {
				log.error("spawned_channel_row_not_deleted", {
					channel_id: channelId,
					err,
				});
			}
		});

	// Stores a channel with its owner. A write that fails leaves the channel
	// tracked, but a restart then loses it unless a handover stores it first.
	const saveRow = (channelId: string, channel: SpawnedChannel) =>
		inTurn(async () => {
			if (!channels.has(channelId)) return;
			const { hubId, number, ownerId } = channel;
			try {
				await db
					.insert(spawnedChannels)
					.values({
						channelId,
						// The hub may have been removed since the join.
						hubId: hubById(hubId) ? hubId : null,
						number,
						ownerId,
					})
					.onConflictDoUpdate({
						target: spawnedChannels.channelId,
						set: { ownerId },
					});
			} catch (err) {
				log.error("spawned_channel_not_recorded", {
					channel_id: channelId,
					hub_id: hubId,
					err,
				});
			}
		});

	const rolesOf = (memberId: string) => [
		...(discord.guild()?.members.cache.get(memberId)?.roles.cache.keys() ?? []),
	];

	// Who owns a channel by the handover rule (GLOSSARY.md). An owner inside
	// keeps it. A rank roles save checks that they are still a Cav member.
	function ownerByRule(
		channelId: string,
		{ ownerId, arriving, wait }: SpawnedChannel,
		ranksSaved = false,
	) {
		const states = discord.guild()?.voiceStates.cache;
		if (!states) return ownerId;
		const inside = [...states]
			.filter(([id, state]) => state.channelId === channelId || id === arriving)
			.map(([id]) => id);
		// An empty channel is about to go, unless it waits out a delete delay.
		if (!inside.length) return wait ? null : ownerId;
		const cavMembers = inside.filter((id) => ladder.cavMember(rolesOf(id)));
		if (ownerId && (ranksSaved ? cavMembers : inside).includes(ownerId))
			return ownerId;
		const place = (id: string) => ladder.place(rolesOf(id));
		const [next] = cavMembers.sort(
			(a, b) => place(a) - place(b) || byUserId(a, b),
		);
		return next ?? null;
	}

	// Posts the ownership notice. A notice that fails leaves the owner as is.
	async function postNotice(
		channelId: string,
		channel: SpawnedChannel,
		event: "create" | "handover",
	) {
		const { ownerId } = channel;
		const hub = hubById(channel.hubId);
		const renamingAllowed = hub?.renamingAllowed ?? true;
		const cache = discord.guild()?.channels.cache;
		const category = cache?.get(cache.get(channelId)?.parentId ?? "")?.name;
		const suggestions =
			ownerId && renamingAllowed
				? suggestNames(
						await billetsOf(ownerId),
						`${hub?.baseString ?? ""} ${category ?? ""}`,
					)
				: [];
		// The channel went or changed hands during the lookup.
		if (!channels.has(channelId) || channel.ownerId !== ownerId) return;
		await discord
			.announce(
				channelId,
				ownershipNotice(
					event,
					ownerId,
					renamingAllowed,
					suggestions.length > 0,
				),
				suggestions,
			)
			.catch((err: unknown) =>
				log.warn("ownership_notice_not_sent", {
					channel_id: channelId,
					owner_id: ownerId,
					err,
				}),
			);
	}

	// Gives a channel another owner, or none.
	async function handOver(
		channelId: string,
		channel: SpawnedChannel,
		ownerId: string | null,
	) {
		channel.ownerId = ownerId;
		log.info("spawned_channel_handed_over", {
			channel_id: channelId,
			hub_id: channel.hubId,
			owner_id: ownerId,
		});
		await Promise.all([
			saveRow(channelId, channel),
			postNotice(channelId, channel, "handover"),
		]);
	}

	// Applies the handover rule to a channel as it stands now.
	async function settleOwner(channelId: string, ranksSaved = false) {
		const channel = channels.get(channelId);
		if (!channel) return;
		const ownerId = ownerByRule(channelId, channel, ranksSaved);
		if (ownerId !== channel.ownerId)
			await handOver(channelId, channel, ownerId);
	}

	function endWait(channel: SpawnedChannel) {
		clearTimeout(channel.wait?.timer);
		channel.wait = undefined;
	}

	// None for a channel whose hub was removed.
	const delayMinutes = ({ hubId }: SpawnedChannel) =>
		hubById(hubId)?.deleteDelayMinutes ?? 0;

	function startWait(
		channelId: string,
		channel: SpawnedChannel,
		emptiedAt: number,
	) {
		const end = emptiedAt + delayMinutes(channel) * 60_000;
		const timer = setTimeout(() => {
			channel.wait = undefined;
			void remove(channelId);
		}, end - Date.now());
		channel.wait = { emptiedAt, timer };
	}

	// Times a hub's empty channels against its delete delay as it stands now.
	// One already empty that long goes at once.
	function retime(hubId: number) {
		for (const [channelId, channel] of channels) {
			if (channel.hubId !== hubId || !channel.wait) continue;
			const { emptiedAt } = channel.wait;
			endWait(channel);
			startWait(channelId, channel, emptiedAt);
		}
	}

	async function untrack(channelId: string) {
		const channel = channels.get(channelId);
		if (!channel) return;
		endWait(channel);
		channels.delete(channelId);
		await deleteRow(channelId);
	}

	// Deletes a channel unless someone is inside. One that Discord does not
	// delete stays tracked until it empties again, or the next restart sweep.
	async function remove(channelId: string) {
		const channel = channels.get(channelId);
		if (!channel || channel.deleting || occupied(channelId) !== false) return;
		const { hubId } = channel;
		const line = { channel_id: channelId, hub_id: hubId };
		channel.deleting = true;
		try {
			await discord.delete(channelId, "empty");
			failing.delete.delete(hubId);
			log.info("spawned_channel_deleted", line);
		} catch (err) {
			if (codeOf(err) !== RESTJSONErrorCodes.UnknownChannel) {
				channel.deleting = false;
				changeRefused("delete", channelId, hubId, err);
				return;
			}
			log.info("spawned_channel_already_gone", line);
		}
		await untrack(channelId);
	}

	// Deletes a channel if it is empty, or starts its hub's delete delay. A
	// channel already in its delay keeps the time it has left.
	async function checkEmpty(channelId: string) {
		const channel = channels.get(channelId);
		if (
			!channel ||
			channel.arriving ||
			channel.wait ||
			occupied(channelId) !== false
		)
			return;
		const minutes = delayMinutes(channel);
		if (minutes <= 0) return remove(channelId);
		startWait(channelId, channel, Date.now());
		log.info("delete_delay_started", {
			channel_id: channelId,
			hub_id: channel.hubId,
			delete_delay_minutes: minutes,
		});
	}

	const recordCreate = (channelId: string, channel: SpawnedChannel) =>
		Promise.all([
			saveRow(channelId, channel),
			postNotice(channelId, channel, "create"),
		]);

	// Deletes at once the channel of a member who never got in. One that can't
	// be deleted, or that someone else joined, stays as any spawned channel.
	async function abandon(channelId: string, channel: SpawnedChannel) {
		channel.arriving = undefined;
		await remove(channelId);
		if (!channels.has(channelId)) return;
		log.info("spawned_channel_kept", { channel_id: channelId });
		channel.ownerId = null;
		channel.ownerId = ownerByRule(channelId, channel);
		await recordCreate(channelId, channel);
	}

	// Keeps the failure for the panel, and tells a member who still waits in the
	// hub that they get no channel.
	async function spawnFailed(hub: Hub, memberId: string, cause: SpawnFailure) {
		lastFailure.set(hub.id, { at: new Date(), cause });
		if (!inChannel(memberId, hub.channelId)) return;
		await discord
			.tell(hub.channelId, memberId, failureText(memberId, cause))
			.catch((err: unknown) =>
				log.warn("spawn_failure_not_told", {
					hub_id: hub.id,
					member_id: memberId,
					err,
				}),
			);
	}

	async function spawn(hub: Hub, memberId: string) {
		if (!hub.enabled) return;
		const line = { hub_id: hub.id, member_id: memberId };
		const parentId = discord
			.guild()
			?.channels.cache.get(hub.channelId)?.parentId;
		if (!parentId) {
			log.warn("spawn_refused", { ...line, cause: "no_category" });
			return spawnFailed(hub, memberId, "no_category");
		}
		for (const s of spawning)
			if (s.hubId === hub.id && s.memberId === memberId) return;

		const number = nextNumber(hub.id);
		const claim = { hubId: hub.id, memberId, number };
		spawning.add(claim);
		let channelId: string;
		try {
			channelId = await discord.create({
				name: channelName(hub.baseString, number),
				parentId,
				userLimit: hub.userLimit,
				bitrate: hub.bitrate,
				permissionsFrom:
					hub.permissionSource === "hub_channel" ? hub.channelId : undefined,
				reason: `hub ${hub.channelId}, creator ${memberId}`,
			});
		} catch (err) {
			spawning.delete(claim);
			const cause = createFailure(err);
			logFailure("create", hub.id, { member_id: memberId, cause, err });
			return spawnFailed(hub, memberId, cause);
		}
		const channel: SpawnedChannel = {
			hubId: hub.id,
			number,
			ownerId: ladder.cavMember(rolesOf(memberId)) ? memberId : null,
			arriving: memberId,
		};
		channels.set(channelId, channel);

		let moveError: unknown;
		let moved = false;
		// A member who left during the create gets no move and no message.
		if (inChannel(memberId, hub.channelId))
			try {
				await discord.move(memberId, channelId);
				moved = true;
			} catch (err) {
				if (!memberLeft(err)) moveError = err;
			}
		spawning.delete(claim);
		if (moveError) {
			const cause: SpawnFailure = "move_failed";
			logFailure("create", hub.id, {
				member_id: memberId,
				channel_id: channelId,
				cause,
				err: moveError,
			});
			await abandon(channelId, channel);
			return spawnFailed(hub, memberId, cause);
		}
		if (!moved) {
			log.info("spawn_abandoned", { ...line, channel_id: channelId });
			return abandon(channelId, channel);
		}
		failing.create.delete(hub.id);
		lastFailure.delete(hub.id);
		log.info("spawned_channel_created", {
			...line,
			channel_id: channelId,
			number,
			owner_id: channel.ownerId,
		});
		await recordCreate(channelId, channel);
	}

	// The restart sweep (GLOSSARY.md).
	async function sweep() {
		const found = channels.size;
		for (const [channelId, channel] of [...channels]) {
			const guild = discord.guild();
			if (!guild) {
				log.warn("restart_sweep_stopped", { cause: "guild_unavailable" });
				return;
			}
			const gone = !guild.channels.cache.has(channelId);
			if (gone && !channel.arriving) await untrack(channelId);
			else if (occupied(channelId)) endWait(channel);
			else await checkEmpty(channelId);
		}
		await Promise.all(channels.keys().map((id) => settleOwner(id)));
		log.info("restart_sweep_finished", { found, tracked: channels.size });
	}

	return {
		// Runs once, before login, so the first join already sees each hub, each
		// number in use and the rank ladder. A failure must stop the bot.
		async load() {
			({ ladder } = await readRankLadder(db));
			for (const hub of await db.select().from(hubsTable))
				hubs.set(hub.channelId, hub);
			for (const { channelId, ...row } of await db
				.select()
				.from(spawnedChannels))
				channels.set(channelId, row);
			log.info("hubs_loaded", { hubs: hubs.size, channels: channels.size });
		},

		// Takes a hub as a panel save stored it. The next join spawns from it, and
		// its live channels keep their names and numbers.
		applyHub(hub: Hub) {
			hubs.set(hub.channelId, hub);
			retime(hub.id);
		},

		// Forgets a removed hub. Its live channels go when they empty, with no
		// delete delay.
		removeHub(hub: Hub) {
			hubs.delete(hub.channelId);
			retime(hub.id);
		},

		// Takes the rank ladder as a panel save stored it, and applies the handover
		// rule to every channel at once. An owner who is no longer a Cav member
		// hands over.
		async applyRankRoles(saved: RankLadder) {
			ladder = saved;
			await Promise.all(channels.keys().map((id) => settleOwner(id, true)));
		},

		// Renames a spawned channel for its owner or a moderator: the one they are
		// in, or the one a suggestion button names, which they need not be in.
		async rename(
			by: { id: string; username: string },
			name: string,
			suggestedFor?: string,
		): Promise<{ renamed: string } | RenameRefusal> {
			const { roleIds: everyHub } = await readRoleSet(db, moderatorRoles);
			const channelId =
				suggestedFor ??
				discord.guild()?.voiceStates.cache.get(by.id)?.channelId;
			if (!channelId) return { refused: "no_voice" };
			const channel = channels.get(channelId);
			if (!channel)
				return suggestedFor
					? { refused: "gone" }
					: { refused: "not_spawned", channelId };
			const { hubId, ownerId } = channel;
			const line = { channel_id: channelId, hub_id: hubId, member_id: by.id };
			// Before the owner, since with renaming off the owner can't help.
			const hub = hubById(hubId);
			if (hub && !hub.renamingAllowed) return { refused: "not_allowed" };
			const moderators = [...everyHub, ...(hub?.moderatorRoleIds ?? [])];
			const moderates = rolesOf(by.id).some((id) => moderators.includes(id));
			if (!moderates && ownerId !== by.id) {
				// Server Settings let in someone who is no Cav member, or the
				// handover rule failed.
				if (!ownerId) log.warn("rename_refused_no_owner", line);
				return { refused: "not_owner", ownerId };
			}

			const before = discord.guild()?.channels.cache.get(channelId)?.name;
			try {
				await discord.rename(
					channelId,
					name,
					`renamed by ${by.username} (${by.id})`,
				);
			} catch (err) {
				if (codeOf(err) === RESTJSONErrorCodes.UnknownChannel) {
					log.info("spawned_channel_already_gone", line);
					await untrack(channelId);
					return { refused: "gone" };
				}
				changeRefused("rename", channelId, hubId, err);
				return err instanceof RateLimitError
					? {
							refused: "rate_limited",
							until: new Date(Date.now() + err.retryAfter),
						}
					: { refused: "discord", cause: createFailure(err) };
			}
			failing.rename.delete(hubId);
			log.info("spawned_channel_renamed", {
				...line,
				username: by.username,
				before,
				after: name,
			});
			return { renamed: name };
		},

		// How many live channels a hub has, and its last spawn failure since a
		// spawn from it succeeded or the bot started.
		status: (hubId: number) => ({
			spawned: channels
				.values()
				.filter((channel) => channel.hubId === hubId)
				.toArray().length,
			failure: lastFailure.get(hubId),
		}),

		// The voice events between two gateway sessions are lost, so each new
		// session sweeps.
		guildAvailable() {
			const states = discord.guild()?.voiceStates.cache ?? new Map();
			unseenJoins = new Set(
				[...states].flatMap(([memberId, { channelId }]) =>
					hubs.has(channelId) ? [memberId] : [],
				),
			);
			// A member no longer in a hub has moved, and the event was lost.
			for (const channel of channels.values())
				if (channel.arriving && !unseenJoins.has(channel.arriving))
					channel.arriving = undefined;
			return sweep();
		},

		async voiceChanged(
			memberId: string,
			from: string | null,
			to: string | null,
		) {
			const unseen = unseenJoins.delete(memberId);
			// discord.js forgets the voice state of a member who leaves the server.
			// Their voice event can come after that, and then names no channel.
			if (!from && !to) {
				for (const [channelId, channel] of [...channels]) {
					if (channel.arriving === memberId) channel.arriving = undefined;
					await checkEmpty(channelId);
				}
				await Promise.all(channels.keys().map((id) => settleOwner(id)));
			}
			// Mute, deafen and stream changes move nobody.
			if (from === to && !unseen) return;

			const joined = to ? channels.get(to) : undefined;
			if (joined?.arriving === memberId) joined.arriving = undefined;
			if (joined?.wait) {
				endWait(joined);
				log.info("delete_delay_cancelled", {
					channel_id: to,
					hub_id: joined.hubId,
					member_id: memberId,
				});
			}
			// The first Cav member to join owns the channel, so this is decided
			// before any wait.
			const joinSettled = to && settleOwner(to);
			// Before the spawn, so a member who leaves an empty channel for its hub
			// gets the same number again.
			if (from && from !== to) await checkEmpty(from);

			const hub = to && !joined ? hubs.get(to) : undefined;
			// Together, so a spawn never waits for a notice.
			await Promise.all([
				joinSettled,
				from && settleOwner(from),
				hub && inChannel(memberId, hub.channelId) && spawn(hub, memberId),
			]);
		},

		// A channel someone deleted by hand. discord.js also emits the event for
		// the bot's own delete.
		async channelDeleted(channelId: string) {
			const channel = channels.get(channelId);
			if (!channel) return;
			if (!channel.deleting)
				log.info("spawned_channel_deleted_by_hand", { channel_id: channelId });
			await untrack(channelId);
		},
	};
}

export type TempVoice = ReturnType<typeof createTempVoice>;
