import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { changeLog } from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import type { PanelConfig } from "../env.ts";
import { readImmuneRoles } from "../immuneRoles.ts";
import { log } from "../log.ts";
import type { ForumUser } from "./auth.ts";
import { type Role, refusals } from "./pages.ts";
import { panelHandler } from "./server.ts";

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
			version: "1.2.3",
			fetch: forum.fetch,
			now: () => clock.now,
		}),
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// A browser with its own cookies. Its forms are same-origin.
	const browser = () => {
		const jar = new Map<string, string>();
		const go = async (
			path: string,
			form?: Record<string, string | string[]>,
			headers: Record<string, string> = { "Sec-Fetch-Site": "same-origin" },
		) => {
			const body = form && new URLSearchParams();
			for (const [key, value] of Object.entries(form ?? {}))
				for (const v of [value].flat()) body?.append(key, v);
			const res = await fetch(origin + path, {
				method: form ? "POST" : "GET",
				redirect: "manual",
				headers: {
					...(form && headers),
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
			return {
				status: res.status,
				location: res.headers.get("location") ?? "",
				body: await res.text(),
			};
		};
		const signIn = async (user: ForumUser, next = "/settings") => {
			const start = await go("/auth/start", { next });
			assert.equal(start.status, 303);
			assert.ok(start.location.startsWith(config.authorizeUrl));
			return go(`/auth/callback?${forum.approve(start.location, user)}`);
		};
		return { go, signIn };
	};
	return { db, forum, clock, browser, origin };
}

describe("the panel", () => {
	it("signs a forum user in and comes back to the page they asked for", async (t) => {
		const { browser, origin } = await scene(t);
		const b = browser();
		const asked = await b.go("/settings?x=1");
		assert.equal(asked.status, 303);
		assert.equal(asked.location, "/signin?next=%2Fsettings%3Fx%3D1");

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
		const page = await b.go("/settings?x=1");
		assert.equal(page.status, 200);
		assert.ok(page.body.includes(admin.username));
		assert.ok(page.body.includes('data-option="10"'));
		// A managed role can't be chosen.
		assert.ok(!page.body.includes('data-option="12"'));
	});

	it("refuses a callback this browser didn't start, or that it already answered", async (t) => {
		const { browser, forum } = await scene(t);
		const b = browser();
		const start = await b.go("/auth/start", { next: "/settings" });
		const approved = forum.approve(start.location, admin);

		const stranger = await browser().go(`/auth/callback?${approved}`);
		assert.equal(stranger.status, 400);
		const forged = await b.go(
			`/auth/callback?${approved.replace(/state=.*/, "state=forged")}`,
		);
		assert.equal(forged.status, 400);
		assert.equal((await b.go(`/auth/callback?${approved}`)).status, 400);
		assert.equal((await b.go("/settings")).status, 303);
	});

	it("lets only panel admins open the Settings page or save it", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(member);
		const page = await b.go("/settings");
		assert.equal(page.status, 403);
		assert.ok(page.body.includes('data-field="no-access"'));
		assert.ok(!page.body.includes('data-rail="settings"'));
		const save = await b.go("/immune-roles", {
			version: "0",
			immune_roles: "10",
		});
		assert.equal(save.status, 403);
		assert.deepEqual(await readImmuneRoles(db), { roleIds: [], version: 0 });
	});

	it("refuses a save another site sent", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		for (const headers of [
			{ "Sec-Fetch-Site": "cross-site" },
			{ Origin: "https://evil.example" },
		] as Record<string, string>[]) {
			const save = await b.go(
				"/immune-roles",
				{ version: "0", immune_roles: "10" },
				headers,
			);
			assert.equal(save.status, 403);
		}
		assert.deepEqual(await readImmuneRoles(db), { roleIds: [], version: 0 });
	});

	it("saves the immune roles, and keeps a stale form's roles for another try", async (t) => {
		const { browser, db } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		const save = await b.go("/immune-roles", {
			version: "0",
			immune_roles: ["10"],
		});
		assert.equal(save.status, 303);
		const landed = await b.go(save.location.replace(/#.*/, ""));
		assert.ok(landed.body.includes('data-field="saved"'));
		assert.deepEqual(await readImmuneRoles(db), {
			roleIds: ["10"],
			version: 1,
		});
		const [entry] = await db.select().from(changeLog);
		assert.equal(entry?.forumUserId, admin.user_id);

		const stale = await b.go("/immune-roles", {
			version: "0",
			immune_roles: ["11"],
		});
		assert.equal(stale.status, 409);
		assert.ok(stale.body.includes(refusals.stale));
		assert.ok(stale.body.includes('data-tag="11"'));
		assert.ok(stale.body.includes('name="version" value="1"'));
		assert.deepEqual(await readImmuneRoles(db), {
			roleIds: ["10"],
			version: 1,
		});
	});

	it("lets a browser keep a static file until the file changes", async (t) => {
		const { origin } = await scene(t);
		const url = `${origin}/static/page-bg2-c1.png`;
		const first = await fetch(url);
		assert.equal(first.status, 200);
		await first.arrayBuffer();
		const tag = first.headers.get("etag") ?? "";
		assert.ok(tag);
		const kept = await fetch(url, { headers: { "If-None-Match": tag } });
		assert.equal(kept.status, 304);
		const changed = await fetch(url, { headers: { "If-None-Match": '"old"' } });
		assert.equal(changed.status, 200);
		await changed.arrayBuffer();
	});

	it("keeps the session while the forum is down, and ends it when the forum refuses the token or two hours pass", async (t) => {
		const { browser, forum, clock } = await scene(t);
		const b = browser();
		await b.signIn(admin);
		forum.down = true;
		assert.equal((await b.go("/settings")).status, 502);
		forum.down = false;
		assert.equal((await b.go("/settings")).status, 200);

		clock.now += 2 * 60 * 60_000;
		const expired = await b.go("/settings");
		assert.equal(expired.location, "/signin?cause=expired&next=%2Fsettings");

		await b.signIn(admin);
		forum.tokens.clear();
		const refused = await b.go("/settings");
		assert.equal(refused.location, "/signin?cause=expired&next=%2Fsettings");
		assert.equal(
			(await b.go("/settings")).location,
			"/signin?next=%2Fsettings",
		);
	});
});
