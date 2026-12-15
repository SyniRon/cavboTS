import {
	Accordion,
	Button,
	CheckIcon,
	Group,
	MultiSelect,
	Pill,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { Refusal } from "../../src/roleSet.ts";
import { Block, Dot, Note, reasons, zulu } from "./console.tsx";

type Choice = { id: string; name: string; colour: string | null };
// The roles a page's pickers offer, and the stored ones that can't be chosen
// again.
export type PickerRoles = {
	choices: Choice[];
	unavailable: (Choice & { reason: keyof typeof reasons })[];
};

export const roleNamer = ({ choices, unavailable }: PickerRoles) => {
	const names = new Map(
		[...choices, ...unavailable].map((r) => [r.id, r.name]),
	);
	return (id: string) => names.get(id) ?? id;
};

// set names the set the picker edits, for a screen reader.
export function RolePicker({
	roles,
	set,
	...props
}: {
	roles: PickerRoles;
	set: string;
	label: string;
	description: string;
	value: string[];
	onChange: (roleIds: string[]) => void;
	readOnly: boolean;
}) {
	const colours = new Map(
		[...roles.choices, ...roles.unavailable].map((r) => [r.id, r.colour]),
	);
	const notes = new Map(
		roles.unavailable.map((r) => [r.id, reasons[r.reason]]),
	);
	const nameOf = roleNamer(roles);
	return (
		<MultiSelect
			{...props}
			inputWrapperOrder={["label", "input", "description"]}
			data={roles.choices.map((r) => ({ value: r.id, label: r.name }))}
			searchable
			selectFirstOptionOnChange
			nothingFoundMessage="No match."
			maxDropdownHeight={330}
			renderOption={({ option, checked }) => (
				<Group gap={8} wrap="nowrap" w="100%">
					<Dot colour={colours.get(option.value)} />
					{option.label}
					{checked && <CheckIcon size={12} className="check" />}
				</Group>
			)}
			renderPill={({ value: id = "", onRemove }) => {
				const note = notes.get(id);
				return (
					<Pill
						withRemoveButton={!props.readOnly}
						onRemove={onRemove}
						removeButtonProps={{
							"aria-label": `Remove ${nameOf(id)} from ${set}`,
						}}
					>
						<Group gap={6} wrap="nowrap">
							<Dot colour={colours.get(id)} />
							{nameOf(id)}
							{note && <span className="off">{note}</span>}
						</Group>
					</Pill>
				);
			}}
		/>
	);
}

// "overtaken" is a stale save from a page with no change of its own.
const refusalText = (
	refusal: Refusal | "overtaken",
	set: string,
	one: string,
) =>
	({
		stale: `Someone saved ${set} after you opened this page, so your changes were not saved. Their save is at the top of the change log. Your roles are still in the picker. Save again to keep them.`,
		overtaken: `Someone saved ${set} after you opened this page, so nothing was saved. The picker shows their roles now.`,
		ineligible: `One of those roles cannot be ${one}. Choose again.`,
		unchanged: `Those are already ${set}, so nothing was saved.`,
	})[refusal];

type Stored = {
	version: number;
	roleIds: string[];
	changes: {
		id: number;
		by: string;
		at: string;
		added: string[];
		removed: string[];
	}[];
};

// A form for one set of roles, with its change log beside it. refresh loads
// the page again and returns the set's version.
export function RoleSetForm({
	title,
	label,
	description,
	set,
	one,
	stored,
	roles,
	save: mutationFn,
	refresh,
}: {
	title: string;
	label: string;
	description: string;
	// "the immune roles", and "an immune role" for one of them.
	set: string;
	one: string;
	stored: Stored;
	roles: PickerRoles;
	save: (json: {
		version: number;
		roleIds: string[];
	}) => Promise<{ saved: number } | { refused: Refusal }>;
	refresh: () => Promise<number>;
}) {
	// The admin's change, with the version it started from, so a save over
	// someone else's answers stale.
	const [draft, setDraft] = useState<{ version: number; roleIds: string[] }>();
	const [refusal, setRefusal] = useState<Refusal | "overtaken">();
	const value = draft?.roleIds ?? stored.roleIds;
	const version = draft?.version ?? stored.version;
	const nameOf = roleNamer(roles);

	const save = useMutation({
		mutationFn,
		throwOnError: true,
		onSuccess: async (result, { roleIds }) => {
			if ("refused" in result) {
				// Nothing was saved, so a failed refresh shows its error page.
				const fresh = await refresh();
				if (result.refused !== "stale") return setRefusal(result.refused);
				// A stale draft takes the version now stored, so saving it again
				// goes through. With no draft the picker shows the new roles.
				if (!draft) return setRefusal("overtaken");
				setRefusal("stale");
				setDraft({ version: fresh, roleIds });
				return;
			}
			setRefusal(undefined);
			notifications.show({
				color: "green",
				title: "Saved.",
				message: roleIds.length
					? `${label} now: ${roleIds.map(nameOf).join(", ")}`
					: `${label} now: none`,
			});
			// The picker holds the saved roles at the saved version until the
			// page has them. A refresh that fails leaves only the change log
			// behind.
			setDraft({ version: result.saved, roleIds });
			await refresh().then(
				() => setDraft(undefined),
				() => {},
			);
		},
	});

	return (
		<div className="two">
			<form
				onSubmit={(e) => {
					e.preventDefault();
					save.mutate({ version, roleIds: value });
				}}
			>
				<Block
					title={title}
					footer={
						<Button type="submit" variant="filled" disabled={save.isPending}>
							Save
						</Button>
					}
				>
					{refusal && (
						<div className="block-row">
							<Note tone="red">{refusalText(refusal, set, one)}</Note>
						</div>
					)}
					<div className="block-row">
						<RolePicker
							roles={roles}
							set={set}
							label={label}
							description={description}
							value={value}
							onChange={(roleIds) => setDraft({ version, roleIds })}
							readOnly={save.isPending}
						/>
					</div>
				</Block>
			</form>
			<Block title="Change log">
				{stored.changes.length ? (
					<Accordion
						// A new save remounts it, so the newest entry opens.
						key={stored.changes[0]?.id}
						multiple
						chevronPosition="left"
						className="changes"
						defaultValue={stored.changes.slice(0, 1).map((c) => String(c.id))}
					>
						{stored.changes.map(({ added, removed, ...c }) => (
							<Accordion.Item key={c.id} value={String(c.id)}>
								<Accordion.Control>
									<span className="who">{c.by}</span>
									<time dateTime={c.at}>{zulu(new Date(c.at))}</time>
								</Accordion.Control>
								<Accordion.Panel>
									{added.length || removed.length ? (
										<dl className="diff">
											<dt>{label.toLowerCase()}</dt>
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
	);
}
