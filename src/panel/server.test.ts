import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { changeLog } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import type { PanelConfig } from "../env.ts";
import { readFoxholeGroup } from "../foxhole/store.ts";
import { readImmuneRoles } from "../immuneRoles.ts";
import { log } from "../log.ts";
import { readRankLadder } from "../rankLadder.ts";
import type { ForumUser } from "./auth.ts";
import { panelHandler, type Role } from "./server.ts";

const config: PanelConfig = {
	host: undefined,
	port: 0,
	baseUrl: "https://panel.example",
	clientId: "panel",
	clientSecret: "secret",
	authorizeUrl: "https://forum.example/oauth2/authorize",
	tokenUrl: "https://forum.example/api/oauth2/token",
	userinfoUrl: "https://forum.example/api/me",
	adminGroupIds: [71],
};

const admin: ForumUser = {
	user_id: 1,
	username: "Example.R",
	user_group_id: 2,
	secondary_group_ids: [71],
};
const member: ForumUser = {
	user_id: 2,
	username: "Other.A",
	user_group_id: 2,
	secondary_group_ids: [5],
};

const roles: Role[] = [
	{
		id: "10",
		name: "Command Staff",
		color: 0xc0392b,
		position: 5,
		managed: false,
	},
	{ id: "11", name: "Moderator", color: 0, position: 3, managed: false },
	{ id: "12", name: "Server Booster", color: 0, position: 1, managed: true },
];

// The forum's OAuth2 server, as far as the panel uses it. A code is good
// once, for the verifier whose challenge its authorization carried.
function fakeForum() {
	const codes = new Map<string, { challenge: string; user: ForumUser }>();
	const f = {
		tokens: new Map<string, ForumUser>(),
		down: false,
		// The user pressing Allow on the consent page.
		approve(authorizeUrl: string, user: ForumUser) {
			const q = new URL(authorizeUrl).searchParams;
			assert.equal(q.get("code_challenge_method"), "S256");
			const code = randomUUID();
			codes.set(code, { challenge: q.get("code_challenge") ?? "", user });
			return `code=${code}&state=${q.get("state")}`;
		},
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			if (f.down) throw new TypeError("fetch failed");
			const url = String(input);
			if (url === config.tokenUrl) {
				const body = new URLSearchParams(String(init?.body));
				const grant = codes.get(body.get("code") ?? "");
				codes.delete(body.get("code") ?? "");
				const verified =
					grant &&
					body.get("client_secret") === config.clientSecret &&
					createHash("sha256")
						.update(body.get("code_verifier") ?? "")
						.digest("base64url") === grant.challenge;
				if (!verified)
					return Response.json({ error: "invalid_grant" }, { status: 400 });
				const token = randomUUID();
				f.tokens.set(token, grant.user);
				return Response.json({ access_token: token, token_type: "Bearer" });
			}
			assert.equal(url, config.userinfoUrl);
			const token = new Headers(init?.headers).get("Authorization")?.slice(7);
			const user = f.tokens.get(token ?? "");
			return user
				? Response.json({ me: user })
				: new Response(null, { status: 401 });
		},
	};
	return f;
}

// A client build: the shell and one hashed asset.
function webBuild() {
	const dir = mkdtempSync(join(tmpdir(), "panel-web-"));
	mkdirSync(join(dir, "assets"));
	writeFileSync(join(dir, "index.html"), "<!doctype html><title>shell</title>");
	writeFileSync(join(dir, "assets", "index-abc123.js"), "export {};");
	return dir;
}

async function scene(t: TestContext) {
	for (const level of ["info", "warn", "error"] as const)
		t.mock.method(log, level, () => {});
	const db = await testDatabase();
	const forum = fakeForum();
	const clock = { now: 0 };
	const server = createServer(
		panelHandler({
			config,
			db,
			roles: () => roles,
			members: () => [["10"], ["10", "11"], ["11"]],
			version: "1.2.3",
			fetch: forum.fetch,
			now: () => clock.now,
			webDir: webBuild(),
		}),
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// A browser with its own cookies. Its requests are same-origin.
	const browser = () => {
		const jar = new Map<string, string>();
		const go = async (
			path: string,
			init: {
				method?: string;
				form?: Record<string, string>;
				json?: unknown;
				headers?: Record<string, string>;
			} = {},
		) => {
			const body = init.form
				? new URLSearchParams(init.form)
				: init.json === undefined
					? undefined
					: JSON.stringify(init.json);
			const res = await fetch(origin + path, {
				method: init.method ?? (body ? "POST" : "GET"),
				redirect: "manual",
				headers: {
					"Sec-Fetch-Site": "same-origin",
					...(init.json !== undefined && {
						"Content-Type": "application/json",
					}),
					...init.headers,
					Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
				},
				body,
			});
			for (const set of res.headers.getSetCookie()) {
				const [pair = ""] = set.split(";");
				const [name = "", value = ""] = pair.split("=");
				if (/Max-Age=0/.test(set)) jar.delete(name);
				else jar.set(name, value);
			}
			const text = await res.text();
			return {
				status: res.status,
				location: res.headers.get("location") ?? "",
				cache: res.headers.get("cache-control") ?? "",
				text,
				json: () => JSON.parse(text),
			};
		};
		const save = (version: number, roleIds: string[]) =>
			go("/api/immune-roles", { method: "PUT", json: { version, roleIds } });
		const signIn = async (user: ForumUser, next = "/settings") => {
			const start = await go("/auth/start", { form: { next } });
			assert.equal(start.status, 303);
			assert.ok(start.location.startsWith(config.authorizeUrl));
			return go(`/auth/callback?${forum.approve(start.location, user)}`);
		};
		return { go, save, signIn };
	};
	return { db, forum, clock, browser, origin };
}

describe("the panel", () => {
	it("signs a forum user in and comes back to the page they asked for", async (t) => {
		const { browser, origin } = await scene(t);
		const b = browser();
		assert.equal((await b.go("/api/session")).status, 401);

		const back = await b.signIn(admin, "/settings?x=1");
		assert.equal(back.status, 303);
		assert.equal(back.location, "/settings?x=1");
		// A proxy may forward a form chunked, with no Content-Length.
		const chunked = await new Promise<number | undefined>((resolve, reject) => {
			const req = request(`${origin}/auth/start`, {
				method: "POST",
				headers: {
					"Sec-Fetch-Site": "same-origin",
					"Content-Type": "application/x-www-form-urlencoded",
					"Transfer-Encoding": "chunked",
				},
			});
			req.on("response", (res) => resolve(res.resume().statusCode));
			req.on("error", reject);
			req.end("next=%2Fsettings");
		});
		assert.equal(chunked, 303);
		const session = await b.go("/api/session");
		assert.deepEqual(session.json(), {
			username: admin.username,
			admin: true,
			foxholeManager: false,
		});
		const ids = (await b.go("/api/settings"))
			.json()
			.choices.map((r: { id: string }) => r.id);
		// Highest first, and a managed role can't be chosen.
		assert.deepEqual(ids, ["10", "11"]);
	});

	it("refuses a callback this browser didn't start, or that it already answered", async (t) => {
		const { browser, forum } = await scene(t);
		const b = browser();
		const start = await b.go("/auth/start", { form: { next: "/settings" } });
		const approved = forum.approve(start.location, admin);

		const stranger = await browser().go(`/auth/callback?${approved}`);
		assert.equal(stranger.location, "/signin?cause=not-started");
		const forged = await b.go(
			`/auth/callback?${approved.replace(/state=.*/, "state=forged")}`,
		);
		assert.equal(forged.location, "/signin?cause=mismatch&next=%2Fsettings");
		const again = await b.go(`/auth/callback?${approved}`);
		assert.equal(again.location, "/signin?cause=not-started");
		assert.equal((await b.go("/api/session")).status, 401);
	});

	it("lets only panel admins read the settings or save them", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(member);
		assert.deepEqual((await b.go("/api/session")).json(), {
			username: member.username,
			admin: false,
			foxholeManager: false,
		});
		assert.equal((await b.go("/api/settings")).status, 403);
		assert.equal((await b.save(0, ["10"])).status, 403);
		const rankSave = await b.go("/api/rank-roles", {
			method: "PUT",
			json: { version: 0, ranks: {}, discharged: null, confirmed: null },
		});
		assert.equal(rankSave.status, 403);
		const groupSave = await b.go("/api/foxhole-group", {
			method: "PUT",
			json: { version: 0, groupId: 5 },
		});
		assert.equal(groupSave.status, 403);
		assert.deepEqual(await readImmuneRoles(db), { roleIds: [], version: 0 });
		assert.equal((await readRankLadder(db)).version, 0);
		assert.equal((await readFoxholeGroup(db)).version, 0);
	});

	it("opens the Foxhole page to the Foxhole group's members from the request after a save names it", async (t) => {
		const { browser } = await scene(t);
		const a = browser();
		const m = browser();
		await a.signIn(admin);
		await m.signIn(member);
		const saveGroup = (version: number, groupId: number) =>
			a.go("/api/foxhole-group", { method: "PUT", json: { version, groupId } });
		assert.equal((await a.go("/api/foxhole")).status, 200);
		assert.equal((await m.go("/api/foxhole")).status, 403);

		assert.deepEqual((await saveGroup(0, 5)).json(), { saved: 1 });
		assert.equal((await m.go("/api/session")).json().foxholeManager, true);
		assert.equal((await m.go("/api/foxhole")).status, 200);
		assert.equal((await m.go("/api/settings")).status, 403);

		const stale = await saveGroup(0, 7);
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		const unchanged = await saveGroup(1, 5);
		assert.equal(unchanged.status, 422);
		assert.deepEqual(unchanged.json(), { refused: "unchanged" });
		const { foxholeGroup } = (await a.go("/api/settings")).json();
		assert.equal(foxholeGroup.groupId, 5);
		assert.deepEqual(
			foxholeGroup.changes.map((c: { before: number; after: number }) => [
				c.before,
				c.after,
			]),
			[[323, 5]],
		);
	});

	it("refuses a save another site sent", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		// The cross-site check covers the API too, for a body of a form's
		// content type.
		const save = await b.go("/api/immune-roles", {
			method: "PUT",
			headers: { "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain" },
			json: { version: 0, roleIds: ["10"] },
		});
		assert.equal(save.status, 403);
		assert.deepEqual(await readImmuneRoles(db), { roleIds: [], version: 0 });
	});

	it("saves the immune roles, and refuses a save from a stale page", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const save = await b.save(0, ["10"]);
		assert.deepEqual(save.json(), { saved: 1 });
		const [entry] = await db.select().from(changeLog);
		assert.equal(entry?.forumUserId, admin.user_id);
		const settings = (await b.go("/api/settings")).json();
		assert.equal(settings.version, 1);
		assert.deepEqual(settings.immune, ["10"]);
		assert.deepEqual(settings.changes[0].added, ["Command Staff"]);

		const stale = await b.save(0, ["11"]);
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json(), { refused: "stale" });
		assert.deepEqual(await readImmuneRoles(db), {
			roleIds: ["10"],
			version: 1,
		});
	});

	it("saves the rank roles once the admin confirms the members it drops", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const put = (json: object) =>
			b.go("/api/rank-roles", { method: "PUT", json });
		const clearSgt = { version: 1, ranks: {}, discharged: null };

		// Nobody holds the role IDs in code, so the first save drops nobody.
		const first = { ranks: { SGT: "10" }, discharged: "" };
		assert.deepEqual((await put({ version: 0, ...first })).json(), {
			saved: 1,
		});
		assert.deepEqual((await put(clearSgt)).json(), {
			dropped: 2,
		});
		assert.deepEqual((await put({ ...clearSgt, confirmed: 2 })).json(), {
			saved: 2,
		});

		const { rankRoles, holders } = (await b.go("/api/settings")).json();
		assert.deepEqual(holders, { "10": 2, "11": 2 });
		assert.equal(rankRoles.version, 2);
		assert.deepEqual(rankRoles.changes[0].fields, [
			{ field: "SGT", before: "Command Staff", after: null },
		]);
	});

	it("serves the client's pages, and lets a browser keep a hashed asset", async (t) => {
		const { browser } = await scene(t);
		const b = browser();
		const page = await b.go("/settings?x=1");
		assert.equal(page.status, 200);
		assert.equal(page.text, "<!doctype html><title>shell</title>");
		assert.equal(page.cache, "no-cache");
		const asset = await b.go("/assets/index-abc123.js");
		assert.equal(asset.status, 200);
		assert.match(asset.cache, /immutable/);
		assert.equal((await b.go("/assets/index-old999.js")).status, 404);
		assert.equal((await b.go("/api/nothing")).status, 404);
	});

	it("keeps the session while the forum is down, and ends it when the forum refuses the token or two hours pass", async (t) => {
		const { browser, forum, clock } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		forum.down = true;
		assert.equal((await b.go("/api/settings")).status, 502);
		forum.down = false;
		assert.equal((await b.go("/api/settings")).status, 200);

		clock.now += 2 * 60 * 60_000;
		const expired = await b.go("/api/settings");
		assert.equal(expired.status, 401);
		assert.deepEqual(expired.json(), { cause: "expired" });

		await b.signIn(admin);
		forum.tokens.clear();
		const refused = await b.go("/api/settings");
		assert.deepEqual(refused.json(), { cause: "expired" });
		assert.deepEqual((await b.go("/api/settings")).json(), {});
	});
});
