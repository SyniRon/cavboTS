import {
	Accordion,
	Button,
	CheckIcon,
	ColorSwatch,
	Group,
	MultiSelect,
	Pill,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
	useMutation,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import type { Refusal } from "../../src/immuneRoles.ts";
import { saveImmuneRoles, settingsQuery } from "./api.ts";
import { Block, Note, PageTitle } from "./console.tsx";

// "overtaken" is a stale save from a page with no change of its own.
const refusals: Record<Refusal | "overtaken", string> = {
	stale:
		"Someone saved the immune roles after you opened this page, so your changes were not saved. Their save is at the top of the change log. Your roles are still in the picker. Save again to keep them.",
	overtaken:
		"Someone saved the immune roles after you opened this page, so nothing was saved. The picker shows their roles now.",
	ineligible: "One of those roles cannot be an immune role. Choose again.",
	unchanged: "Those are already the immune roles, so nothing was saved.",
};

// Why a stored role can't be chosen again.
const reasons = {
	deleted: "not in the server",
	managed: "managed by an integration",
};

const monthNames = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

// A time as the regiment writes it, in Zulu (GLOSSARY.md).
const zulu = (at: Date) =>
	`${at.getUTCDate()} ${monthNames[at.getUTCMonth()]} ${at.getUTCFullYear()} ${String(at.getUTCHours()).padStart(2, "0")}${String(at.getUTCMinutes()).padStart(2, "0")}z`;

const Dot = ({ colour }: { colour: string | null | undefined }) => (
	<ColorSwatch
		color={colour ?? "var(--line-hi)"}
		size={10}
		withShadow={false}
	/>
);

export function Settings() {
	const { data } = useSuspenseQuery(settingsQuery);
	const queryClient = useQueryClient();
	// The admin's change, with the version it started from, so a save over
	// someone else's answers stale.
	const [draft, setDraft] = useState<{ version: number; roleIds: string[] }>();
	const [refusal, setRefusal] = useState<keyof typeof refusals>();
	const value = draft?.roleIds ?? data.immune;
	const roles = new Map(
		[...data.choices, ...data.unavailable].map((r) => [r.id, r]),
	);
	const nameOf = (id: string) => roles.get(id)?.name ?? id;
	const notes = new Map(data.unavailable.map((r) => [r.id, reasons[r.reason]]));

	const save = useMutation({
		mutationFn: saveImmuneRoles,
		throwOnError: true,
		onSuccess: async (result, { roleIds }) => {
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows its error page.
				const fresh = await queryClient.fetchQuery(settingsQuery);
				if (result.refused !== "stale") return setRefusal(result.refused);
				// A stale draft takes the version now stored, so saving it again
				// goes through. With no draft the picker shows the new roles.
				if (!draft) return setRefusal("overtaken");
				setRefusal("stale");
				setDraft({ version: fresh.version, roleIds });
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: roleIds.length
					? `Immune roles now: ${roleIds.map(nameOf).join(", ")}`
					: "No immune roles now.",
			});
			// The picker holds the saved roles at the saved version until the
			// page has them. A refresh that fails leaves only the change log
			// behind.
			setDraft({ version: result.saved, roleIds });
			await queryClient.fetchQuery(settingsQuery).then(
				() => setDraft(undefined),
				() => {},
			);
		},
	});

	return (
		<>
			<PageTitle
				title="Settings"
				desc="The settings here apply to the whole server."
			/>
			<div className="two">
				<form
					onSubmit={(e) => {
						e.preventDefault();
						save.mutate({
							version: draft?.version ?? data.version,
							roleIds: value,
						});
					}}
				>
					<Block
						title="Warnings"
						footer={
							<Button type="submit" variant="filled" disabled={save.isPending}>
								Save
							</Button>
						}
					>
						{refusal && (
							<div className="block-row">
								<Note tone="red">{refusals[refusal]}</Note>
							</div>
						)}
						<div className="block-row">
							<MultiSelect
								label="Immune roles"
								description="/warn refuses members holding one of these roles. Bots and server admins are always immune."
								inputWrapperOrder={["label", "input", "description"]}
								data={data.choices.map((r) => ({ value: r.id, label: r.name }))}
								value={value}
								onChange={(roleIds) =>
									setDraft({ version: draft?.version ?? data.version, roleIds })
								}
								readOnly={save.isPending}
								searchable
								selectFirstOptionOnChange
								nothingFoundMessage="No match."
								maxDropdownHeight={330}
								renderOption={({ option, checked }) => (
									<Group gap={8} wrap="nowrap" w="100%">
										<Dot colour={roles.get(option.value)?.colour} />
										{option.label}
										{checked && <CheckIcon size={12} className="check" />}
									</Group>
								)}
								renderPill={({ value: id = "", onRemove }) => {
									const note = notes.get(id);
									return (
										<Pill
											withRemoveButton={!save.isPending}
											onRemove={onRemove}
											removeButtonProps={{
												"aria-label": `Remove ${nameOf(id)} from the immune roles`,
											}}
										>
											<Group gap={6} wrap="nowrap">
												<Dot colour={roles.get(id)?.colour} />
												{nameOf(id)}
												{note && <span className="off">{note}</span>}
											</Group>
										</Pill>
									);
								}}
							/>
						</div>
					</Block>
				</form>
				<Block title="Change log">
					{data.changes.length ? (
						<Accordion
							// A new save remounts it, so the newest entry opens.
							key={data.changes[0]?.id}
							multiple
							chevronPosition="left"
							className="changes"
							defaultValue={data.changes.slice(0, 1).map((c) => String(c.id))}
						>
							{data.changes.map(({ added, removed, ...c }) => (
								<Accordion.Item key={c.id} value={String(c.id)}>
									<Accordion.Control>
										<span className="who">{c.by}</span>
										<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
									</Accordion.Control>
									<Accordion.Panel>
										{added.length || removed.length ? (
											<dl className="diff">
												<dt>immune roles</dt>
												<dd>
													{added.map((n, i) => (
														// biome-ignore lint/suspicious/noArrayIndexKey: two roles can share a name
														<ins key={i}>+ {n}</ins>
													))}
													{removed.map((n, i) => (
														// biome-ignore lint/suspicious/noArrayIndexKey: two roles can share a name
														<del key={i}>{n}</del>
													))}
												</dd>
											</dl>
										) : (
											<span className="off">No field changed.</span>
										)}
									</Accordion.Panel>
								</Accordion.Item>
							))}
						</Accordion>
					) : (
						<div className="block-row">
							No changes made through the panel yet.
						</div>
					)}
				</Block>
			</div>
		</>
	);
}
