import { SlashCommandBuilder } from "discord.js";
import {
	getMilpacByUsername,
	type Milpac,
	profileUrl,
	searchRosterByPosition,
} from "../cavApi.ts";
import { lookupFailed, timeSince } from "./milpac.ts";
import type { Command } from "./types.ts";

export const eligibleHeading =
	"The following S6 members are eligible for Full Status:";
export const noAssignment = "⚠️ No matching assignment record found";
export const emptyRoster =
	"⚠️ The 7Cav API lists no S6 members. This shouldn't happen.";
export const skippedNote =
	"⚠️ Left out, because the 7Cav API couldn't give their milpac:";

// Each milpac fetch takes over a second, so the fetches run side by side.
const fetchLimit = 10;

const assignmentTypes = new Set([
	"RECORD_TYPE_ASSIGNMENT",
	"RECORD_TYPE_TRANSFER",
]);

// Lower case, one space between words, and no plural s, so the title
// "S6 IT Specialists" matches the record "Assigned s6 it specialist".
function normalize(text: string) {
	return text
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => word.replace(/s$/, ""))
		.join(" ");
}

// The date of the latest assignment or transfer record that names `title`.
function assignedOn(title: string, records: Milpac["records"]) {
	const position = normalize(title);
	const times = records
		.filter(
			(record) =>
				assignmentTypes.has(record.recordType) &&
				normalize(record.recordDetails).includes(position),
		)
		.map((record) => record.recordDate.getTime());
	return times.length > 0 ? new Date(Math.max(...times)) : undefined;
}

// A line for each IT position in S6 that the member got before `cutoff`, or
// that no record dates. An undated line sorts last.
function eligibleLines(milpac: Milpac, cutoff: Date, now: Date) {
	const url = profileUrl(milpac);
	const name = url
		? `[${milpac.user.username}](<${url}>)`
		: milpac.user.username;
	return [milpac.primary, ...milpac.secondaries]
		.map((position) => position.positionTitle)
		.filter((title) => title.includes("IT") && title.includes("S6"))
		.flatMap((title) => {
			const since = assignedOn(title, milpac.records);
			if (since && since >= cutoff) return [];
			return {
				at: since?.getTime() ?? Number.MAX_SAFE_INTEGER,
				text: `${name} (${title}) - ${since ? timeSince(since, now) : noAssignment}`,
			};
		});
}

// Every member's milpac lookup, in roster order, `fetchLimit` at a time.
async function fetchMilpacs(usernames: string[]) {
	const lookups: Awaited<ReturnType<typeof getMilpacByUsername>>[] = [];
	const queue = usernames.entries();
	const worker = async () => {
		for (const [i, username] of queue)
			lookups[i] = await getMilpacByUsername(username);
	};
	await Promise.all(Array.from({ length: fetchLimit }, worker));
	return lookups;
}

// The reply to /s6-it-check at `now`: each S6 member who has held an IT
// position for six months or more.
export async function s6ItCheck(now: Date) {
	const roster = await searchRosterByPosition("S6");
	if (roster === "failed" || roster === "unreadable") return lookupFailed;
	const usernames =
		roster === "not_found"
			? []
			: Object.values(roster.profiles).map((member) => member.user.username);
	if (usernames.length === 0) return emptyRoster;

	const cutoff = new Date(now);
	cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
	const lookups = await fetchMilpacs(usernames);
	const skipped = usernames.filter((_, i) => typeof lookups[i] === "string");
	const lines = lookups
		.flatMap((lookup) =>
			typeof lookup === "string" ? [] : eligibleLines(lookup, cutoff, now),
		)
		.sort((a, b) => a.at - b.at)
		.map((line) => line.text);

	if (skipped.length > 0) lines.push(`${skippedNote} ${skipped.join(", ")}`);
	return [eligibleHeading, ...lines].join("\n");
}

export default {
	data: new SlashCommandBuilder()
		.setName("s6-it-check")
		.setDescription("Return S6 IT Members eligible for full status"),

	async execute(interaction) {
		await interaction.deferReply();
		await interaction.editReply(await s6ItCheck(new Date()));
	},
} satisfies Command;
