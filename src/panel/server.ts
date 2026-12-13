import { readFileSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { extname, join } from "node:path";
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
	clearedCookie,
	cookie,
	cookiesOf,
	createSessions,
	forumClient,
	isAdmin,
	newSignin,
	returnPath,
	type Session,
	sessionCookie,
	signinCookie,
} from "./auth.ts";
import type { Html } from "./html.ts";
import {
	type Cause,
	causes,
	errorPage,
	type Frame,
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

const settingsPath = "/settings";
// The largest form, the Settings page's, is far smaller.
const maxBody = 1 << 20;

const contentTypes: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".png": "image/png",
	".woff2": "font/woff2",
};

// Read once, so a missing file stops the bot at startup.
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
	].map((name) => [name, readFileSync(join(staticDir, name))]),
);

class TooLarge extends Error {}

async function formOf(req: IncomingMessage) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req as AsyncIterable<Buffer>) {
		size += chunk.length;
		if (size > maxBody) throw new TooLarge();
		chunks.push(chunk);
	}
	return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

// A browser marks a request another site made. The panel carries no form
// token, so it refuses any such request that would change something.
function crossSite(req: IncomingMessage, baseUrl: string) {
	const site = req.headers["sec-fetch-site"];
	if (site) return site !== "same-origin" && site !== "none";
	const origin = req.headers.origin;
	return origin !== undefined && origin !== baseUrl;
}

export function panelHandler(deps: PanelDeps) {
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

	function send(
		res: ServerResponse,
		status: number,
		page: Html,
		cookies: string[] = [],
	) {
		res.writeHead(status, {
			"Content-Type": "text/html; charset=utf-8",
			"X-Frame-Options": "DENY",
			"Set-Cookie": cookies,
		});
		res.end(page.html);
	}

	function redirect(res: ServerResponse, to: string, cookies: string[] = []) {
		res.writeHead(303, { Location: to, "Set-Cookie": cookies }).end();
	}

	const signinUrl = (cause?: Cause, next = "") => {
		const q = new URLSearchParams();
		if (cause) q.set("cause", cause);
		if (next && next !== "/") q.set("next", next);
		return q.size ? `/signin?${q}` : "/signin";
	};

	const errorAt = (
		res: ServerResponse,
		status: number,
		session: Session | undefined,
		failure: string,
		title: string,
		message: string,
		way: Way,
		address?: string,
	) =>
		send(
			res,
			status,
			layout(
				frame(session),
				title,
				errorPage(failure, title, message, way, address),
			),
		);

	const forumUnavailable = "The forum did not answer";

	// A GET's own address, for its sign-in to come back to. Any other
	// request asks for no page.
	const askedFor = (req: IncomingMessage, url: URL) =>
		req.method === "GET" || req.method === "HEAD"
			? url.pathname + url.search
			: "";

	type Handler = (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		session: Session,
		id: string,
	) => Promise<void> | void;

	// The gate of every signed-in page: a live session, and a group check
	// that passes on this request. The check decides what the session opens
	// but never ends it.
	const withSession =
		(next: Handler) =>
		async (req: IncomingMessage, res: ServerResponse, url: URL) => {
			const id = cookiesOf(req.headers.cookie).get(sessionCookie);
			const found = id ? sessions.get(id) : undefined;
			if (!id || !found) {
				return redirect(res, signinUrl(undefined, askedFor(req, url)), [
					clearedCookie(sessionCookie),
				]);
			}
			if (found === "expired") {
				log.info("panel_session_ended", { reason: "expired" });
				return redirect(res, signinUrl("expired", askedFor(req, url)), [
					clearedCookie(sessionCookie),
				]);
			}
			const check = await forum.groupCheck(found.accessToken);
			if (check.outcome === "unavailable") {
				log.warn("panel_group_check_unavailable", {
					username: found.user.username,
					err: check.err,
				});
				return errorAt(
					res,
					502,
					found,
					"forum",
					forumUnavailable,
					"Cavbot2 could not reach the forum. Nothing changed and you are still signed in.",
					{ retry: returnPath(askedFor(req, url)) },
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
				return redirect(res, signinUrl(check.outcome, askedFor(req, url)), [
					clearedCookie(sessionCookie),
				]);
			}
			found.user = check.user;
			found.admin = isAdmin(check.user, config.adminGroupIds);
			return next(req, res, url, found, id);
		};

	// Pages and saves for panel admins alone. Anyone else gets the no-access
	// page, and the request does nothing.
	const withAdmin = (next: Handler) =>
		withSession((req, res, url, session, id) => {
			if (session.admin) return next(req, res, url, session, id);
			if (req.method === "POST")
				log.info("panel_save_refused", {
					path: url.pathname,
					username: session.user.username,
					forum_user_id: session.user.user_id,
				});
			send(
				res,
				403,
				layout(frame(session), "No access", noAccessPage(settingsPath)),
			);
		});

	// The roles a save may add: live and not managed.
	const eligibleOf = (roles: Role[]) =>
		new Set(roles.filter((r) => !r.managed).map((r) => r.id));

	async function renderSettings(
		res: ServerResponse,
		session: Session,
		status: number,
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
		send(
			res,
			status,
			layout(
				frame(session, "settings"),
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
	const noGuildData = (
		req: IncomingMessage,
		res: ServerResponse,
		session: Session,
	) =>
		errorAt(
			res,
			503,
			session,
			"no-guild-data",
			"Discord hasn't sent the server's roles yet",
			"Cavbot2 is still connecting to Discord. Nothing changed. Try again in a moment.",
			{ retry: settingsPath },
			req.method === "POST" ? settingsPath : undefined,
		);

	const settings = withAdmin(async (req, res, url, session) => {
		const roles = deps.roles();
		if (!roles) return noGuildData(req, res, session);
		const saved = url.searchParams.get("version");
		await renderSettings(res, session, 200, roles, {
			savedVersion:
				url.searchParams.get("saved") === "warnings" && saved
					? Number(saved)
					: undefined,
		});
	});

	const saveRoles = withAdmin(async (req, res, _url, session) => {
		const form = await formOf(req);
		const roles = deps.roles();
		if (!roles) return noGuildData(req, res, session);
		const raw = form.get("version") ?? "";
		const posted = {
			// A version that isn't a number matches none, so the form is stale.
			version: /^\d+$/.test(raw) ? Number(raw) : -1,
			roleIds: form.getAll("immune_roles"),
		};
		const by = {
			forumUserId: session.user.user_id,
			forumUsername: session.user.username,
		};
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
			return renderSettings(
				res,
				session,
				result.refused === "stale" ? 409 : 422,
				roles,
				{
					version: result.refused === "stale" ? undefined : posted.version,
					selected: posted.roleIds,
					refusal: result.refused,
					address: `${settingsPath}#warnings`,
				},
			);
		}
		log.info("panel_immune_roles_saved", {
			role_ids: posted.roleIds.join(","),
			username: by.forumUsername,
			forum_user_id: by.forumUserId,
		});
		redirect(
			res,
			`${settingsPath}?${new URLSearchParams({ saved: "warnings", version: String(result.saved) })}#warnings`,
		);
	});

	const landing = withSession((_req, res, _url, session) =>
		session.admin
			? redirect(res, settingsPath)
			: send(res, 403, layout(frame(session), "No access", noAccessPage("/"))),
	);

	const notFound = withSession((_req, res, url, session) =>
		errorAt(
			res,
			404,
			session,
			"not-found",
			"Page not found",
			"The panel has no page at this address.",
			session.admin
				? { back: settingsPath, label: "Go to Settings" }
				: { back: "/", label: "Go to the panel" },
			url.pathname,
		),
	);

	function signin(res: ServerResponse, url: URL) {
		const raw = url.searchParams.get("cause");
		const cause =
			raw && Object.hasOwn(causes, raw) ? (raw as Cause) : undefined;
		const next = url.searchParams.get("next") ?? undefined;
		send(res, 200, layout(frame(), "Sign in", signinPage(cause, next)));
	}

	async function authStart(req: IncomingMessage, res: ServerResponse) {
		const form = await formOf(req);
		const next = returnPath(form.get("next") ?? "");
		const { state, verifier } = newSignin();
		const id = sessions.addPending({ state, verifier, next });
		if (!id) {
			log.warn("panel_signin_refused", { reason: "too_many_pending" });
			res
				.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" })
				.end("too many sign-ins in progress, try again in a few minutes");
			return;
		}
		redirect(res, forum.authorizeUrl(state, verifier), [
			cookie(signinCookie, id),
		]);
	}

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

	// The one GET that creates state. The state the pending sign-in holds
	// defends it.
	async function authCallback(
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
	) {
		const clear = [clearedCookie(signinCookie)];
		const failed = (failure: keyof typeof callbackFailures, next?: string) => {
			log.info("panel_signin_unfinished", { failure });
			const [title, message] = callbackFailures[failure];
			send(
				res,
				400,
				layout(
					frame(),
					title,
					errorPage(failure, title, message, { signInAgain: next }),
				),
				clear,
			);
		};
		const forumDown = (next: string, err: unknown) => {
			log.warn("panel_signin_forum_unavailable", { err });
			send(
				res,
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
				clear,
			);
		};

		const id = cookiesOf(req.headers.cookie).get(signinCookie);
		if (!id) return failed("signin-not-started");
		const pending = sessions.takePending(id);
		if (!pending) return failed("signin-too-slow");
		const q = url.searchParams;
		if (!q.get("state") || q.get("state") !== pending.state) {
			log.warn("panel_signin_state_mismatch");
			return failed("signin-mismatch", pending.next);
		}
		if (q.get("error")) {
			// Deny on the forum's consent page, or the forum refused.
			log.info("panel_signin_unfinished", { forum_error: q.get("error") });
			return redirect(res, signinUrl("unfinished", pending.next), clear);
		}
		const code = q.get("code");
		if (!code) return failed("signin-no-code", pending.next);

		const exchange = await forum.exchange(code, pending.verifier);
		if ("refused" in exchange) {
			log.warn("panel_signin_refused", { status: exchange.refused });
			return redirect(res, signinUrl(undefined, pending.next), clear);
		}
		if ("unavailable" in exchange)
			return forumDown(pending.next, exchange.unavailable);

		const check = await forum.groupCheck(exchange.token);
		if (check.outcome === "unavailable")
			return forumDown(pending.next, check.err);
		if (check.outcome !== "passed") {
			log.info("panel_signin_refused", { cause: check.outcome });
			return redirect(res, signinUrl(check.outcome, pending.next), clear);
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
		redirect(res, pending.next, [...clear, cookie(sessionCookie, sessionId)]);
	}

	// No group check first, so a user the forum no longer admits can still
	// sign out.
	function authSignout(req: IncomingMessage, res: ServerResponse) {
		const id = cookiesOf(req.headers.cookie).get(sessionCookie);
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
		redirect(res, signinUrl("signed-out"), [clearedCookie(sessionCookie)]);
	}

	function serveStatic(res: ServerResponse, name: string) {
		const file = staticFiles.get(name);
		if (!file) {
			res.writeHead(404).end();
			return;
		}
		res
			.writeHead(200, {
				"Content-Type": contentTypes[extname(name)] ?? "",
				"Cache-Control": "no-cache",
			})
			.end(file);
	}

	async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
		const get = req.method === "GET" || req.method === "HEAD";
		const post = req.method === "POST";
		const path = url.pathname;
		if (get && path.startsWith("/static/"))
			return serveStatic(res, path.slice("/static/".length));
		if (get && path === "/signin") return signin(res, url);
		if (post && path === "/auth/start") return authStart(req, res);
		if (get && path === "/auth/callback") return authCallback(req, res, url);
		if (post && path === "/auth/signout") return authSignout(req, res);
		if (get && path === "/") return landing(req, res, url);
		if (get && path === settingsPath) return settings(req, res, url);
		if (post && path === "/immune-roles") return saveRoles(req, res, url);
		if (get) return notFound(req, res, url);
		res.writeHead(405).end();
	}

	return async (req: IncomingMessage, res: ServerResponse) => {
		let url: URL | undefined;
		try {
			if (
				!(req.method === "GET" || req.method === "HEAD") &&
				crossSite(req, config.baseUrl)
			) {
				res
					.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
					.end("cross-origin request refused");
				return;
			}
			url = new URL(req.url ?? "/", config.baseUrl);
			await route(req, res, url);
		} catch (err) {
			if (err instanceof TooLarge) {
				res.writeHead(413).end();
				return;
			}
			// The path alone: a callback's query holds its OAuth code.
			log.error("panel_request_failed", { path: url?.pathname, err });
			if (res.headersSent) return void res.end();
			// The fault can come after a write, so the page never says nothing
			// changed.
			// A callback's address holds a code it can't use again.
			const retry =
				url?.pathname === "/auth/callback"
					? "/"
					: returnPath((url && askedFor(req, url)) || settingsPath);
			errorAt(
				res,
				500,
				undefined,
				"server",
				"The panel could not finish this",
				"Cavbot2 hit a fault of its own and stopped before it finished. Try again shows the page as it stands now.",
				{ retry },
				retry,
			);
		}
	};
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
