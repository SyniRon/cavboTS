import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { etag } from "hono/etag";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Database } from "../db/index.ts";
import type { PanelConfig } from "../env.ts";
import {
	immuneRoleChanges,
	type Refusal,
	readImmuneRoles,
	saveImmuneRoles,
} from "../immuneRoles.ts";
import { log } from "../log.ts";
import {
	cookieOptions,
	createSessions,
	forumClient,
	isAdmin,
	newSignin,
	returnPath,
	type Session,
	sessionCookie,
	signinCookie,
} from "./auth.ts";
import {
	type Cause,
	causes,
	errorPage,
	type Frame,
	type Html,
	layout,
	noAccessPage,
	type Role,
	settingsPage,
	signinPage,
	type Way,
} from "./pages.ts";

// The panel (GLOSSARY.md): the bot's web UI, served from the bot's process.

export type PanelDeps = {
	config: PanelConfig;
	db: Database;
	// The guild's roles, or undefined while Discord has sent none.
	roles: () => Role[] | undefined;
	version: string;
	fetch?: typeof fetch;
	now?: () => number;
};

type PanelEnv = { Variables: { session: Session } };
type PanelContext = Context<PanelEnv>;

const settingsPath = "/settings";
// The largest form, the Settings page's, is far smaller.
const maxBody = 1 << 20;

const contentTypes: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".png": "image/png",
	".woff2": "font/woff2",
};

// Read once, so a missing file stops the bot at startup. The ETag lets a
// browser keep its copy until a release changes the file.
const staticDir = join(import.meta.dirname, "static");
const staticFiles = new Map(
	[
		"panel.css",
		"panel.js",
		"roboto-latin.woff2",
		"logo-m.png",
		"page-bg2-c1.png",
		"icon-16.png",
		"icon-32.png",
		"icon-48.png",
	].map((name) => {
		const body = readFileSync(join(staticDir, name));
		const hash = createHash("sha256").update(body).digest("base64url");
		return [
			name,
			{
				body: new Uint8Array(body),
				type: contentTypes[extname(name)] ?? "",
				etag: `"${hash.slice(0, 22)}"`,
			},
		];
	}),
);

// A GET's own address, for its sign-in to come back to. Any other request
// asks for no page. Read from the URL as sent, since Hono's path is decoded.
function askedFor(c: Context) {
	if (c.req.method !== "GET" && c.req.method !== "HEAD") return "";
	const { pathname, search } = new URL(c.req.url);
	return pathname + search;
}

export function panelApp(deps: PanelDeps) {
	const { config, db } = deps;
	const now = deps.now ?? Date.now;
	const sessions = createSessions(now);
	const forum = forumClient(config, deps.fetch ?? fetch);
	const forumUrl = new URL(config.authorizeUrl).origin;

	const frame = (session?: Session, page?: Frame["page"]): Frame => ({
		user: session && {
			username: session.user.username,
			admin: session.admin,
		},
		page,
		forumUrl,
		version: deps.version,
	});

	function send(c: Context, status: ContentfulStatusCode, page: Html) {
		c.header("X-Frame-Options", "DENY");
		return c.html(page, status);
	}

	const signinUrl = (cause?: Cause, next = "") => {
		const q = new URLSearchParams();
		if (cause) q.set("cause", cause);
		if (next && next !== "/") q.set("next", next);
		return q.size ? `/signin?${q}` : "/signin";
	};

	const errorAt = (
		c: Context,
		status: ContentfulStatusCode,
		session: Session | undefined,
		failure: string,
		title: string,
		message: string,
		way: Way,
		address?: string,
	) =>
		send(
			c,
			status,
			layout(
				frame(session),
				title,
				errorPage(failure, title, message, way, address),
			),
		);

	const forumUnavailable = "The forum did not answer";

	const endedSession = (c: Context, cause?: Cause) => {
		deleteCookie(c, sessionCookie, cookieOptions);
		return c.redirect(signinUrl(cause, askedFor(c)), 303);
	};

	// The gate of every signed-in page: a live session, and a group check
	// that passes on this request. The check decides what the session opens
	// but never ends it.
	const withSession = createMiddleware<PanelEnv>(async (c, next) => {
		const id = getCookie(c, sessionCookie, cookieOptions.prefix);
		const found = id ? sessions.get(id) : undefined;
		if (!id || !found) return endedSession(c);
		if (found === "expired") {
			log.info("panel_session_ended", { reason: "expired" });
			return endedSession(c, "expired");
		}
		const check = await forum.groupCheck(found.accessToken);
		if (check.outcome === "unavailable") {
			log.warn("panel_group_check_unavailable", {
				username: found.user.username,
				err: check.err,
			});
			return errorAt(
				c,
				502,
				found,
				"forum",
				forumUnavailable,
				"Cavbot2 could not reach the forum. Nothing changed and you are still signed in.",
				{ retry: returnPath(askedFor(c)) },
				"/",
			);
		}
		if (check.outcome !== "passed") {
			sessions.end(id);
			log.info("panel_session_ended", {
				reason: check.outcome,
				username: found.user.username,
				forum_user_id: found.user.user_id,
			});
			return endedSession(c, check.outcome);
		}
		found.user = check.user;
		found.admin = isAdmin(check.user, config.adminGroupIds);
		c.set("session", found);
		await next();
	});

	// Pages and saves for panel admins alone. Anyone else gets the no-access
	// page, and the request does nothing.
	const adminOnly = createMiddleware<PanelEnv>(async (c, next) => {
		const { session } = c.var;
		if (session.admin) return next();
		if (c.req.method === "POST")
			log.info("panel_save_refused", {
				path: c.req.path,
				username: session.user.username,
				forum_user_id: session.user.user_id,
			});
		return send(
			c,
			403,
			layout(frame(session), "No access", noAccessPage(settingsPath)),
		);
	});

	// The roles a save may add: live and not managed.
	const eligibleOf = (roles: Role[]) =>
		new Set(roles.filter((r) => !r.managed).map((r) => r.id));

	async function renderSettings(
		c: PanelContext,
		status: ContentfulStatusCode,
		roles: Role[],
		shown: {
			// The version a save left the roles at, for its note.
			savedVersion?: number;
			refusal?: Refusal;
			address?: string;
			// A refused save's form, as posted.
			version?: number;
			selected?: readonly string[];
		},
	) {
		const [stored, changes] = await Promise.all([
			readImmuneRoles(db),
			immuneRoleChanges(db),
		]);
		return send(
			c,
			status,
			layout(
				frame(c.var.session, "settings"),
				"Settings",
				settingsPage({
					roles,
					version: shown.version ?? stored.version,
					stored: stored.roleIds,
					selected: shown.selected ?? stored.roleIds,
					changes,
					// The note shows only while the roles stand as that save left them.
					saved: !!shown.savedVersion && shown.savedVersion === stored.version,
					refusal: shown.refusal,
					address: shown.address,
				}),
			),
		);
	}

	// A save answered here names the Settings page as its address.
	const noGuildData = (c: PanelContext) =>
		errorAt(
			c,
			503,
			c.var.session,
			"no-guild-data",
			"Discord hasn't sent the server's roles yet",
			"Cavbot2 is still connecting to Discord. Nothing changed. Try again in a moment.",
			{ retry: settingsPath },
			c.req.method === "POST" ? settingsPath : undefined,
		);

	// The callback's failures that leave the visitor signed out.
	const callbackFailures = {
		"signin-not-started": [
			"This sign-in didn't start here",
			"This browser has no sign-in in progress, so this one can't finish here.",
		],
		"signin-too-slow": [
			"The sign-in took too long",
			"A sign-in has five minutes to come back from the forum, so you are not signed in.",
		],
		"signin-mismatch": [
			"The sign-in didn't match",
			"The forum sent back a sign-in this browser didn't start, so you are not signed in.",
		],
		"signin-no-code": [
			"The forum didn't finish the sign-in",
			"The forum sent you back without signing you in, so you are not signed in.",
		],
	} as const;

	const app = new Hono<PanelEnv>();

	// The panel carries no form token, so it refuses any request another
	// site made that would change something.
	app.use(csrf({ origin: config.baseUrl }), bodyLimit({ maxSize: maxBody }));

	app.get("/static/:name", etag(), (c) => {
		const file = staticFiles.get(c.req.param("name"));
		if (!file) return c.body(null, 404);
		return c.body(file.body, 200, {
			"Content-Type": file.type,
			"Cache-Control": "no-cache",
			ETag: file.etag,
		});
	});

	app.get("/signin", (c) => {
		const raw = c.req.query("cause");
		const cause =
			raw && Object.hasOwn(causes, raw) ? (raw as Cause) : undefined;
		return send(
			c,
			200,
			layout(frame(), "Sign in", signinPage(cause, c.req.query("next"))),
		);
	});

	app.post("/auth/start", async (c) => {
		const form = new URLSearchParams(await c.req.text());
		const next = returnPath(form.get("next") ?? "");
		const { state, verifier } = newSignin();
		const id = sessions.addPending({ state, verifier, next });
		if (!id) {
			log.warn("panel_signin_refused", { reason: "too_many_pending" });
			return c.text(
				"too many sign-ins in progress, try again in a few minutes",
				503,
			);
		}
		setCookie(c, signinCookie, id, cookieOptions);
		return c.redirect(forum.authorizeUrl(state, verifier), 303);
	});

	// The one GET that creates state. The state the pending sign-in holds
	// defends it.
	app.get("/auth/callback", async (c) => {
		const id = getCookie(c, signinCookie, cookieOptions.prefix);
		deleteCookie(c, signinCookie, cookieOptions);
		const failed = (failure: keyof typeof callbackFailures, next?: string) => {
			log.info("panel_signin_unfinished", { failure });
			const [title, message] = callbackFailures[failure];
			return send(
				c,
				400,
				layout(
					frame(),
					title,
					errorPage(failure, title, message, { signInAgain: next }),
				),
			);
		};
		const forumDown = (next: string, err: unknown) => {
			log.warn("panel_signin_forum_unavailable", { err });
			return send(
				c,
				502,
				layout(
					frame(),
					forumUnavailable,
					errorPage(
						"forum",
						forumUnavailable,
						"The forum did not answer while you were signing in, so you are not signed in. Sign in again takes you back to the forum.",
						{ signInAgain: next === "/" ? undefined : next },
					),
				),
			);
		};

		if (!id) return failed("signin-not-started");
		const pending = sessions.takePending(id);
		if (!pending) return failed("signin-too-slow");
		const state = c.req.query("state");
		if (!state || state !== pending.state) {
			log.warn("panel_signin_state_mismatch");
			return failed("signin-mismatch", pending.next);
		}
		const error = c.req.query("error");
		if (error) {
			// Deny on the forum's consent page, or the forum refused.
			log.info("panel_signin_unfinished", { forum_error: error });
			return c.redirect(signinUrl("unfinished", pending.next), 303);
		}
		const code = c.req.query("code");
		if (!code) return failed("signin-no-code", pending.next);

		const exchange = await forum.exchange(code, pending.verifier);
		if ("refused" in exchange) {
			log.warn("panel_signin_refused", { status: exchange.refused });
			return c.redirect(signinUrl(undefined, pending.next), 303);
		}
		if ("unavailable" in exchange)
			return forumDown(pending.next, exchange.unavailable);

		const check = await forum.groupCheck(exchange.token);
		if (check.outcome === "unavailable")
			return forumDown(pending.next, check.err);
		if (check.outcome !== "passed") {
			log.info("panel_signin_refused", { cause: check.outcome });
			return c.redirect(signinUrl(check.outcome, pending.next), 303);
		}
		const admin = isAdmin(check.user, config.adminGroupIds);
		const sessionId = sessions.add({
			accessToken: exchange.token,
			user: check.user,
			admin,
		});
		log.info("panel_sign_in", {
			username: check.user.username,
			forum_user_id: check.user.user_id,
			panel_admin: admin,
		});
		setCookie(c, sessionCookie, sessionId, cookieOptions);
		return c.redirect(pending.next, 303);
	});

	// No group check first, so a user the forum no longer admits can still
	// sign out.
	app.post("/auth/signout", (c) => {
		const id = getCookie(c, sessionCookie, cookieOptions.prefix);
		if (id) {
			const session = sessions.get(id);
			sessions.end(id);
			if (typeof session === "object")
				log.info("panel_session_ended", {
					reason: "sign-out",
					username: session.user.username,
					forum_user_id: session.user.user_id,
				});
		}
		deleteCookie(c, sessionCookie, cookieOptions);
		return c.redirect(signinUrl("signed-out"), 303);
	});

	app.get("/", withSession, (c) =>
		c.var.session.admin
			? c.redirect(settingsPath, 303)
			: send(
					c,
					403,
					layout(frame(c.var.session), "No access", noAccessPage("/")),
				),
	);

	app.get(settingsPath, withSession, adminOnly, (c) => {
		const roles = deps.roles();
		if (!roles) return noGuildData(c);
		const saved = c.req.query("version");
		return renderSettings(c, 200, roles, {
			savedVersion:
				c.req.query("saved") === "warnings" && saved
					? Number(saved)
					: undefined,
		});
	});

	app.post("/immune-roles", withSession, adminOnly, async (c) => {
		const form = new URLSearchParams(await c.req.text());
		const roles = deps.roles();
		if (!roles) return noGuildData(c);
		const raw = form.get("version") ?? "";
		const posted = {
			// A version that isn't a number matches none, so the form is stale.
			version: /^\d+$/.test(raw) ? Number(raw) : -1,
			roleIds: form.getAll("immune_roles"),
		};
		const { user } = c.var.session;
		const by = { forumUserId: user.user_id, forumUsername: user.username };
		const result = await saveImmuneRoles(db, posted, eligibleOf(roles), by);
		if ("refused" in result) {
			log.info("panel_save_refused", {
				form: "warnings",
				refusal: result.refused,
				username: by.forumUsername,
				forum_user_id: by.forumUserId,
			});
			// After a stale refusal the form takes the version now stored, so
			// saving it again goes through. After any other it keeps the one
			// it posted.
			return renderSettings(c, result.refused === "stale" ? 409 : 422, roles, {
				version: result.refused === "stale" ? undefined : posted.version,
				selected: posted.roleIds,
				refusal: result.refused,
				address: `${settingsPath}#warnings`,
			});
		}
		log.info("panel_immune_roles_saved", {
			role_ids: posted.roleIds.join(","),
			username: by.forumUsername,
			forum_user_id: by.forumUserId,
		});
		return c.redirect(
			`${settingsPath}?${new URLSearchParams({ saved: "warnings", version: String(result.saved) })}#warnings`,
			303,
		);
	});

	app.get("*", withSession, (c) =>
		errorAt(
			c,
			404,
			c.var.session,
			"not-found",
			"Page not found",
			"The panel has no page at this address.",
			c.var.session.admin
				? { back: settingsPath, label: "Go to Settings" }
				: { back: "/", label: "Go to the panel" },
			new URL(c.req.url).pathname,
		),
	);

	// Every GET has a page above, so what is left is a method the address
	// doesn't take.
	app.notFound((c) => c.body(null, 405));

	app.onError((err, c) => {
		if (err instanceof HTTPException) return err.getResponse();
		const { pathname } = new URL(c.req.url);
		// The path alone: a callback's query holds its OAuth code.
		log.error("panel_request_failed", { path: pathname, err });
		// The fault can come after a write, so the page never says nothing
		// changed. A callback's address holds a code it can't use again.
		const retry =
			pathname === "/auth/callback"
				? "/"
				: returnPath(askedFor(c) || settingsPath);
		return errorAt(
			c,
			500,
			undefined,
			"server",
			"The panel could not finish this",
			"Cavbot2 hit a fault of its own and stopped before it finished. Try again shows the page as it stands now.",
			{ retry },
			retry,
		);
	});

	return app;
}

export function panelHandler(deps: PanelDeps) {
	const app = panelApp(deps);
	// hono/body-limit rebuilds a request with no Content-Length with the
	// native Request, which can't read the adapter's own, so Hono gets a clone.
	// The adapter's default fix swaps the process's global Request and
	// Response, which discord.js shares.
	return getRequestListener((req) => app.fetch(req.clone()), {
		overrideGlobalObjects: false,
	});
}

export async function startPanel(deps: PanelDeps) {
	const server = createServer(panelHandler(deps));
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(deps.config.port, deps.config.host, resolve);
	});
	log.info("panel_listening", { port: deps.config.port });
	return server;
}
