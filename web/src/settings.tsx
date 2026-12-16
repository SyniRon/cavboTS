import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { saveAoRoles, saveImmuneRoles, settingsQuery } from "./api.ts";
import { PageTitle } from "./console.tsx";
import { FoxholeGroup } from "./foxholeGroup.tsx";
import { JoinersGroups } from "./joinersGroups.tsx";
import { RankRoles } from "./rankRoles.tsx";
import { RoleSetForm } from "./roleSet.tsx";

export function Settings() {
	const { data } = useSuspenseQuery(settingsQuery);
	const queryClient = useQueryClient();
	return (
		<>
			<PageTitle
				title="Settings"
				desc="The settings here apply to the whole server."
			/>
			<RoleSetForm
				title="Warnings"
				label="Immune roles"
				description="/warn refuses members holding one of these roles. Bots and server admins are always immune."
				set="the immune roles"
				one="an immune role"
				stored={{
					version: data.version,
					roleIds: data.immune,
					changes: data.changes,
				}}
				roles={data}
				save={saveImmuneRoles}
				refresh={async () =>
					(await queryClient.fetchQuery(settingsQuery)).version
				}
			/>
			<RankRoles />
			<div id="ao-roles">
				<RoleSetForm
					title="AO roles"
					label="Roles"
					description="The Joiners page counts new members by these roles."
					set="the AO roles"
					one="an AO role"
					stored={data.aoRoles}
					roles={data}
					save={saveAoRoles}
					refresh={async () =>
						(await queryClient.fetchQuery(settingsQuery)).aoRoles.version
					}
				/>
			</div>
			<FoxholeGroup />
			<JoinersGroups />
		</>
	);
}
