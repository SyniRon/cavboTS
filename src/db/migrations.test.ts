import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { it } from "node:test";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./index.ts";
import { testDatabase } from "./testing.ts";

// The bot migrates on every start, so a second run must change nothing.
it("applies every migration to an empty database once", async () => {
	const db = await testDatabase();
	await migrate(db, { migrationsFolder });

	const applied = await db.execute<{ name: string }>(
		sql`select name from drizzle.__drizzle_migrations order by name`,
	);
	assert.deepEqual(
		applied.rows.map((row) => row.name),
		readdirSync(migrationsFolder).sort(),
	);
});
