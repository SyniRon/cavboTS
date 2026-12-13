import { SlashCommandBuilder } from "discord.js";
import {
	getServiceHistory,
	profileUrl,
	type ServiceHistory,
	searchRosterByPosition,
} from "../cavApi.ts";
import { log } from "../log.ts";
import { lookupFailed, timeSince } from "./milpac.ts";
import type { Command } from "./types.ts";

export const departments = [
	"S1",
	"S2",
	"S3",
	"S5",
	"S6",
	"S7",
	"WAG",
	"RTC",
	"RRD",
	"MP",
	"ODS",
	"NCOA",
] as const;
type Department = (typeof departments)[number];

// The command reads milpac records typed by hand, so its answer can be wrong.
export const disclaimer =
	"⚠️ This command cannot be made completely accurate. Please check the output carefully.";
export const rosterUnreadable =
	"❌ The 7Cav API sent a roster the bot can't read, so it can't check it.";
export const emptyRoster = (department: Department) =>
	`❌ The 7Cav API sent an empty ${department} roster. A department always has members, so try again in a few minutes.`;
export const noneEligible = (department: Department) =>
	`No ${department} members found eligible for AFSM`;
export const skipped = (count: number) =>
	`⚠️ ${count} ${count === 1 ? "member" : "members"} skipped because the bot couldn't read their milpac`;

const serviceRecordTypes = new Set([
	"RECORD_TYPE_ASSIGNMENT",
	"RECORD_TYPE_TRANSFER",
	"RECORD_TYPE_ELOA",
	"RECORD_TYPE_DISCHARGE",
]);
// Records that name the department or that take a member out of the regiment.
const relevantWords = ["ELOA", "Discharge", "Retired"];
// A relevant record that ends service. "Relieved" counts only on a record
// that names the department, and "Returned from ELOA" counts too.
const leaveWords = ["Relieved", ...relevantWords];

// The date a member's wait for an AFSM in `department` counts from at `now`:
// their last AFSM for it, or else the start of their current unbroken service
// in it. Undefined when they are not eligible: that service or that AFSM is
// under a year old.
export function afsmSince(
	history: ServiceHistory,
	department: Department,
	now: Date,
) {
	const events = history.records
		.filter(
			(record) =>
				serviceRecordTypes.has(record.recordType) &&
				[department, ...relevantWords].some((word) =>
					record.recordDetails.includes(word),
				),
		)
		.toSorted((a, b) => a.recordDate.getTime() - b.recordDate.getTime());
	let start: Date | undefined;
	for (const record of events) {
		if (leaveWords.some((word) => record.recordDetails.includes(word)))
			start = undefined;
		else start ??= record.recordDate;
	}

	const yearAgo = new Date(now);
	yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
	if (!start || start >= yearAgo) return undefined;

	const lastAward = history.awards
		.filter(
			(award) =>
				award.awardName === "Armed Forces Service Medal" &&
				award.awardDetails.includes(department),
		)
		.map((award) => award.awardDate)
		.reduce<Date | undefined>(
			(latest, at) => (latest && latest >= at ? latest : at),
			undefined,
		);
	if (lastAward && lastAward >= yearAgo) return undefined;
	return lastAward ?? start;
}

// Runs `fn` on every item, at most `limit` at a time, keeping the items' order.
async function mapLimit<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T) => Promise<R>,
) {
	const out: R[] = [];
	// The workers share one iterator, so each item goes to exactly one of them.
	const queue = items.entries();
	const worker = async () => {
		for (const [i, item] of queue) out[i] = await fn(item);
	};
	await Promise.all(Array.from({ length: limit }, worker));
	return out;
}

// The reply to /afsm for `department` at `now`. A member whose milpac can't
// be read is skipped and counted, and the rest are still checked.
export async function afsmReply(
	department: Department,
	now: Date,
	lookups: {
		searchRosterByPosition: typeof searchRosterByPosition;
		getServiceHistory: typeof getServiceHistory;
	} = { searchRosterByPosition, getServiceHistory },
) {
	const roster = await lookups.searchRosterByPosition(department);
	if (roster === "unreadable") return rosterUnreadable;
	// The API answers a search with no match with an empty roster, never a 404.
	if (typeof roster === "string") return lookupFailed;
	const members = Object.values(roster.profiles);
	if (members.length === 0) {
		log.error("afsm_roster_empty", { department });
		return emptyRoster(department);
	}

	// A member holding the department as their primary position is excluded.
	const candidates = members.filter(
		(member) =>
			member.secondaries.some((position) =>
				position.positionTitle.includes(department),
			) && !member.primary.positionTitle.includes(department),
	);
	// Each milpac fetch takes about a second and a department can have 50
	// candidates, so they run in parallel, 10 at a time to spare the API.
	const checked = await mapLimit(candidates, 10, async (member) => {
		const { username } = member.user;
		const history = await lookups.getServiceHistory(username);
		if (typeof history === "string") {
			log.error("afsm_member_skipped", { department, username, miss: history });
			return "skipped";
		}
		const since = afsmSince(history, department, now);
		if (!since) return undefined;
		const url = profileUrl(member);
		if (!url) {
			log.error("afsm_member_skipped", {
				department,
				username,
				uniformUrl: member.uniformUrl,
			});
			return "skipped";
		}
		return { username, url, since };
	});

	const eligible = checked
		.filter((result) => typeof result === "object")
		.toSorted((a, b) => a.since.getTime() - b.since.getTime());
	const skippedCount = checked.filter((result) => result === "skipped").length;
	return [
		disclaimer,
		eligible.length > 0
			? `The following ${department} members are eligible for AFSM:`
			: noneEligible(department),
		...eligible.map(
			(member) =>
				`[${member.username}](<${member.url}>) (${timeSince(member.since, now)})`,
		),
		skippedCount > 0 && skipped(skippedCount),
	]
		.filter((line) => line !== false)
		.join("\n");
}

export default {
	data: new SlashCommandBuilder()
		.setName("afsm")
		.setDescription(
			"Return any users eligible for AFSM for the chosen department",
		)
		.addStringOption((option) =>
			option
				.setName("department")
				.setDescription("Department to check for AFSM eligibility")
				.setRequired(true)
				.addChoices(...departments.map((name) => ({ name, value: name }))),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const choice = interaction.options.getString("department", true);
		const department = departments.find((name) => name === choice);
		// Discord sends only one of the choices.
		if (!department) throw new Error(`unknown department ${choice}`);
		await interaction.editReply(await afsmReply(department, new Date()));
	},
} satisfies Command;
