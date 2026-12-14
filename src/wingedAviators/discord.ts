import { setTimeout as sleep } from "node:timers/promises";
import { getMilpacByDiscordId } from "../cavApi.ts";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { memberList } from "../memberList.ts";
import { createWingedAviators } from "./runtime.ts";

function members() {
	const guildMembers = client.guilds.cache.get(env.guildId)?.members;
	if (!guildMembers) throw new Error("the guild is not available");
	return guildMembers;
}

export const wingedAviators = createWingedAviators(
	db,
	{
		setRole: (user, role, holds, reason) =>
			holds
				? members().addRole({ user, role, reason })
				: members().removeRole({ user, role, reason }),
		members: () => {
			const list = memberList.read();
			return list.status === "complete" && list.connected
				? new Map(list.members.map((m) => [m.id, [...m.roles.cache.keys()]]))
				: undefined;
		},
		roles: (id) => {
			const member = client.guilds.cache
				.get(env.guildId)
				?.members.cache.get(id);
			return member && [...member.roles.cache.keys()];
		},
		milpac: getMilpacByDiscordId,
		sleep: (ms) => sleep(ms),
	},
	env.wingedAviatorRoleIds,
);
