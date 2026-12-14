import type { FoxholeRole } from "../../src/foxhole/core.ts";
import type { FoxholePage, Preview, PreviewBody } from "./api.ts";

export type Holder = FoxholePage["holders"][number];
export type PastedLine = NonNullable<Preview["lines"]>[number];

// core.ts reads the bot's env, so the client keeps its own copy of the labels.
export const roleLabel = {
	internal: "Internal",
	external: "External",
} as const satisfies Record<FoxholeRole, string>;

export const rolesLabel = (roles: readonly FoxholeRole[]) =>
	roles.length > 1
		? "Internal and External"
		: roles.map((r) => roleLabel[r]).join("");

// A Record over the union, so a unit added to the registry fails the build
// until it is listed here.
type Unit = Extract<PreviewBody, { kind: "roster_add" }>["unit"];
const unitSet: Record<Unit, true> = { "D/ACD": true };
export const units = Object.keys(unitSet);
export const isUnit = (name: string): name is Unit => name in unitSet;

export const plural = (n: number, one: string, many: string) =>
	n === 1 ? one : many;
export const members = (n: number) => `${n} ${plural(n, "member", "members")}`;

export const filters = [
	{ name: "all", label: "All", keep: () => true },
	{
		name: "internal",
		label: "Internal",
		keep: (h) => h.holds.includes("internal"),
	},
	{
		name: "external",
		label: "External",
		keep: (h) => h.holds.includes("external"),
	},
	{ name: "approved", label: "Approved", keep: (h) => h.approved.length > 0 },
	{ name: "flagged", label: "Flagged", keep: (h) => h.flags.length > 0 },
] as const satisfies readonly {
	name: string;
	label: string;
	keep: (h: Holder) => boolean;
}[];
export type Filter = (typeof filters)[number];

// A search for a display name, username, ID or note, ignoring case.
export const matches = (h: Holder, search: string) => {
	const q = search.trim().toLowerCase();
	return (
		!q ||
		[h.displayName, h.username, h.id, h.note].some((s) =>
			s.toLowerCase().includes(q),
		)
	);
};

// The add Confirm's member IDs: each line's member and each line's pick.
// `gets` counts the distinct members who would get the role.
export function addConfirm(
	lines: readonly PastedLine[],
	picks: ReadonlyMap<number, string>,
) {
	const ids = new Set<string>();
	const gets = new Set<string>();
	for (const line of lines) {
		const match =
			line.result === "pick"
				? line.choices.find((c) => c.memberId === picks.get(line.line))
				: "memberId" in line
					? line
					: undefined;
		if (!match) continue;
		ids.add(match.memberId);
		if (match.result === "gets") gets.add(match.memberId);
	}
	return { memberIds: [...ids], gets: gets.size };
}
