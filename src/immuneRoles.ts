import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { changeLog, immuneRoles } from "./db/schema.ts";

// The immune roles (GLOSSARY.md): /warn reads them at each use, and a panel
// admin sets them on the Settings page.

type Reader = Pick<Database, "select">;

export async function readImmuneRoles(db: Reader) {
	const [row] = await db
		.select({ roleIds: immuneRoles.roleIds, version: immuneRoles.version })
		.from(immuneRoles);
	return row ?? { roleIds: [], version: 0 };
}

// The forum user a save is recorded against.
export type Editor = { forumUserId: number; forumUsername: string };

export type Refusal = "stale" | "ineligible" | "unchanged";

const sameSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));

// Saves the immune roles from a form that loaded them at `version`, with
// the change log entry in the same transaction. A posted role must be
// eligible, or already immune: a deleted role stays until someone removes
// it. A refusal writes nothing.
export async function saveImmuneRoles(
	db: Database,
	posted: { version: number; roleIds: readonly string[] },
	eligible: ReadonlySet<string>,
	by: Editor,
): Promise<{ saved: number } | { refused: Refusal }> {
	return db.transaction(async (tx) => {
		const before = await readImmuneRoles(tx);
		if (posted.version !== before.version) return { refused: "stale" };
		const roleIds = [...new Set(posted.roleIds)].sort();
		if (roleIds.some((id) => !eligible.has(id) && !before.roleIds.includes(id)))
			return { refused: "ineligible" };
		if (sameSet(roleIds, before.roleIds)) return { refused: "unchanged" };

		// A save that lands between this read and the write moves the version
		// on, so the write matches no row and this save is stale.
		const [written] =
			before.version === 0
				? await tx
						.insert(immuneRoles)
						.values({ roleIds, version: 1 })
						.onConflictDoNothing()
						.returning()
				: await tx
						.update(immuneRoles)
						.set({ roleIds, version: sql`${immuneRoles.version} + 1` })
						.where(eq(immuneRoles.version, before.version))
						.returning();
		if (!written) return { refused: "stale" };
		await tx.insert(changeLog).values({
			...by,
			action: "immune_roles",
			diff: {
				immune_roles: { before: before.roleIds.toSorted(), after: roleIds },
			},
		});
		return { saved: written.version };
	});
}

// The newest saves of the immune roles, newest first.
export const immuneRoleChanges = (db: Database, limit = 10) =>
	db
		.select()
		.from(changeLog)
		.where(eq(changeLog.action, "immune_roles"))
		.orderBy(desc(changeLog.id))
		.limit(limit);
