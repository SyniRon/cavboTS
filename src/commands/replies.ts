import { escapeMarkdown } from "discord.js";
import { type LookupMiss, profileUrl } from "../cavApi.ts";

export const cavYellow = 0xfbcc29;

export const lookupFailed =
	"❌ Couldn't get that from the 7Cav API. Try again in a few minutes.";
export const milpacUnreadable =
	"❌ The 7Cav API sent a milpac the bot can't read, so it can't be shown.";

export const failureReplies = {
	failed: lookupFailed,
	unreadable: milpacUnreadable,
} satisfies Record<Exclude<LookupMiss, "not_found">, string>;

// `name` linked to the member's roster profile, undefined when their uniform
// URL names no milpac. The angle brackets stop Discord's link preview.
export function profileLink(member: { uniformUrl: string }, name: string) {
	const url = profileUrl(member);
	return url && `[${escapeMarkdown(name)}](<${url}>)`;
}
