import { html } from "hono/html";
import type { changeLog } from "../db/schema.ts";
import type { Refusal } from "../immuneRoles.ts";

// The panel's pages, ported from the Go panel's templates with its look
// (deprecated/PRODUCT.md, Look).

// Hono's html tag escapes every value but another html result.
export type Html = ReturnType<typeof html>;

// A guild role as the panel reads it from discord.js, @everyone left out.
export type Role = {
	id: string;
	name: string;
	color: number;
	position: number;
	managed: boolean;
};

// What every page's rail shows. A page with no user has the signed-out rail.
export type Frame = {
	user?: { username: string; admin: boolean };
	// The page the rail marks as open.
	page?: "settings";
	forumUrl: string;
	version: string;
};

export function layout(frame: Frame, title: string, content: Html) {
	const rail =
		frame.user === undefined
			? html`<aside class="rail">
    <div class="mark"><a href="${frame.forumUrl}"><img src="/static/logo-m.png" alt="7Cav forum"></a></div>
    <div class="foot"><a href="${frame.forumUrl}">Back to the forum</a></div>
    ${version(frame)}
  </aside>`
			: html`<aside class="rail">
    <div class="mark"><a href="/" data-rail="landing"><img src="/static/logo-m.png" alt="cavbot2 panel"></a></div>
    <nav>${frame.user.admin && html`<a class="item${frame.page === "settings" ? " is-selected" : ""}" href="/settings" data-rail="settings">Settings</a>`}</nav>
    <div class="me">
      <small>Signed in as</small>
      <div class="name" data-field="username">${frame.user.username}</div>
      <form method="post" action="/auth/signout"><button type="submit" class="btn">Sign out</button></form>
    </div>
    <div class="foot"><a href="${frame.forumUrl}">Back to the forum</a></div>
    ${version(frame)}
  </aside>`;
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · cavbot2 panel</title>
<link rel="icon" type="image/png" sizes="16x16" href="/static/icon-16.png">
<link rel="icon" type="image/png" sizes="32x32" href="/static/icon-32.png">
<link rel="icon" type="image/png" sizes="48x48" href="/static/icon-48.png">
<link rel="stylesheet" href="/static/panel.css">
<script src="/static/panel.js" defer></script>
</head>
<body>
<div class="console">
  ${rail}
${content}
</div>
</body>
</html>
`;
}

// The release workflow's deploy probe reads the signed-out rail for the
// bytes ">cavbot2 <version><", so the text stays exactly that.
const version = (frame: Frame) =>
	html`<div class="ver">cavbot2 ${frame.version}</div>`;

// Why a session ended, as the sign-in page says it.
export const causes = {
	expired: html`<div class="note note--neutral">Your session ended. Please sign in again.</div>`,
	unfinished: html`<div class="note note--neutral">The sign-in didn't finish, so you are not signed in.</div>`,
	"signed-out": html`<div role="status"><div class="note note--ok">You're signed out.</div></div>`,
	refused: html`<div class="note">The forum would not tell Cavbot2 who you are, so you are not signed in.</div>`,
};
export type Cause = keyof typeof causes;

// A form that starts a sign-in, which comes back to `next`.
const signInForm = (label: string, next: string | undefined) =>
	html`<form method="post" action="/auth/start">${next && html`<input type="hidden" name="next" value="${next}">`}<button type="submit" class="btn btn--cta">${label}</button></form>`;

export const signinPage = (
	cause: Cause | undefined,
	next: string | undefined,
) =>
	html`<main class="body"${cause && html` data-cause="${cause}"`}>
  <h1 class="title">Sign in</h1>
  <p class="desc">The cavbot2 panel is where panel admins change what the bot does in Discord.</p>
  <div class="narrow">
    ${cause && causes[cause]}
    <div class="block">
      <h2 class="block-header">Use your 7cav.us forum account</h2>
      <div class="submit-row">${signInForm("Sign in with the forum", next)}</div>
    </div>
  </div>
</main>`;

// The way on from an error page.
export type Way =
	| { signInAgain: string | undefined }
	| { back: string; label: string }
	| { retry: string };

export const errorPage = (
	failure: string,
	title: string,
	message: string,
	way: Way,
	address?: string,
) =>
	html`<main class="body" data-failure="${failure}"${address && html` data-address="${address}"`}>
  <h1 class="title">${title}</h1>
  <div class="block narrow">
    <div class="block-row"><p>${message}</p></div>
    <div class="submit-row">${
			"signInAgain" in way
				? signInForm("Sign in again", way.signInAgain)
				: "back" in way
					? html`<a class="btn" href="${way.back}" data-back>${way.label}</a>`
					: html`<a class="btn" href="${way.retry}" data-retry>Try again</a>`
		}</div>
  </div>
</main>`;

const noAccessMessage = "Your forum groups don't allow this. Nothing changed.";

export const noAccessPage = (address: string) =>
	html`<main class="body" data-address="${address}">
  <h1 class="title">No access</h1>
  <div class="block narrow">
    <div class="block-row"><p data-field="no-access">${noAccessMessage}</p></div>
  </div>
</main>`;

export const refusals: Record<Refusal, string> = {
	stale:
		"Someone saved the immune roles after you opened this page, so your changes were not saved. Their save is at the top of the change log below. Your roles are still in the picker. Save again to keep them.",
	ineligible: "One of those roles cannot be an immune role. Choose again.",
	unchanged: "Those are already the immune roles, so nothing was saved.",
};

export type ChangeEntry = Pick<
	typeof changeLog.$inferSelect,
	"id" | "forumUsername" | "at" | "diff"
>;

export type SettingsView = {
	roles: Role[];
	version: number;
	stored: readonly string[];
	// The picker's tags: the stored roles, or the roles a refused save posted.
	selected: readonly string[];
	changes: ChangeEntry[];
	saved: boolean;
	refusal?: Refusal;
	// The address that shows the page, on a page that answers a save.
	address?: string;
};

const field = "immune_roles";
const set = "the immune roles";

// Why a stored role can't be chosen again, or undefined when it can.
export function unavailable(roles: Role[], id: string) {
	const role = roles.find((r) => r.id === id);
	if (!role) return "not in the server";
	if (role.managed) return "managed by an integration";
	return undefined;
}

const colourOf = (role: Role | undefined) =>
	role?.color ? `#${role.color.toString(16).padStart(6, "0")}` : "";

const dot = (colour: string) =>
	colour
		? html`<span class="dot" style="background:${colour}"></span>`
		: html`<span class="dot dot--none"></span>`;

const tag = (id: string, label: string, colour: string, note?: string) =>
	html`<li class="tag tag--pick" data-tag="${id}"><input type="hidden" name="${field}" value="${id}">${dot(colour)}<span data-label>${label}</span>${note && html` <span class="off">${note}</span>`} <button type="button" class="tag-remove" data-remove><span aria-hidden="true">&times;</span><span class="visually-hidden">Remove <span data-label>${label}</span> from ${set}</span></button></li>`;

// The tags are the selected eligible roles, highest first, then the
// selected stored roles that are no longer eligible, each with its reason.
// The search offers the eligible roles not selected.
function picker(view: SettingsView) {
	const eligible = view.roles
		.filter((r) => !r.managed)
		.toSorted((a, b) => b.position - a.position);
	const chosen = eligible.filter((r) => view.selected.includes(r.id));
	const kept = view.stored
		.filter((id) => view.selected.includes(id))
		.flatMap((id) => {
			const note = unavailable(view.roles, id);
			return note ? [{ id, note }] : [];
		})
		.toSorted((a, b) => a.id.localeCompare(b.id));
	const candidates = eligible.filter((r) => !view.selected.includes(r.id));
	return html`<div class="picker" data-field="${field}" data-picker>
  <ul class="tags" data-tags>${chosen.map((r) => tag(r.id, r.name, colourOf(r)))}${kept.map(
		({ id, note }) => {
			const role = view.roles.find((r) => r.id === id);
			return tag(id, role?.name ?? id, colourOf(role), note);
		},
	)}</ul>
  <button type="button" class="btn btn--small" data-add aria-expanded="false">Add a role<span class="visually-hidden"> to ${set}</span></button>
  <div class="search" data-search hidden>
    <input type="search" class="search-input" data-search-input autocomplete="off" placeholder="Type to filter" aria-label="Search roles">
    <ul class="search-list" role="listbox" data-list tabindex="-1">
      ${candidates.map(
				(r) =>
					html`<li role="option" data-option="${r.id}" data-label="${r.name}" data-colour="${colourOf(r)}" tabindex="-1">${dot(colourOf(r))}${r.name}</li>`,
			)}
    </ul>
    <div class="off search-none" data-empty hidden>No match.</div>
    <div class="off search-none" data-none hidden>Nothing left to add.</div>
  </div>
  <template data-tag-template>${tag("", "", "")}</template>
</div>`;
}

const monthNames = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

// A time as the regiment writes it, in Zulu (GLOSSARY.md).
export const zulu = (at: Date) =>
	`${at.getUTCDate()} ${monthNames[at.getUTCMonth()]} ${at.getUTCFullYear()} ${String(at.getUTCHours()).padStart(2, "0")}${String(at.getUTCMinutes()).padStart(2, "0")}z`;

// A role list as the change log shows it: by name where the guild still has
// the role, else by ID.
const roleText = (roles: Role[], value: unknown) => {
	const ids = Array.isArray(value) ? value.map(String) : [];
	return (
		ids.map((id) => roles.find((r) => r.id === id)?.name ?? id).join(", ") ||
		"none"
	);
};

// Newest first, the newest open.
const changeLogBlock = (roles: Role[], changes: ChangeEntry[]) =>
	html`<h2 class="block-header">Change log</h2>
    ${
			changes.length
				? changes.map((c, i) => {
						const d = c.diff[field];
						return html`<details class="block-row change" data-entry="${c.id}"${i === 0 && html` open`}>
      <summary class="change-head">
        <span class="change-who" data-field="username">${c.forumUsername}</span>
        <span class="tag" data-field="action">update</span>
        <time data-field="at" datetime="${c.at.toISOString()}">${zulu(c.at)}</time>
      </summary>
      ${
				d
					? html`<dl class="change-fields">
        <div data-change="${field}"><dt>immune roles</dt><dd><span data-field="before">${roleText(roles, d.before)}</span> <span class="arrow">&rarr;</span> <span data-field="after">${roleText(roles, d.after)}</span></dd></div>
      </dl>`
					: html`<div class="off">No field changed.</div>`
			}
    </details>`;
					})
				: html`<div class="block-row">No changes made through the panel yet.</div>`
		}`;

export const settingsPage = (view: SettingsView) =>
	html`<main class="body" data-page="settings"${view.address && html` data-address="${view.address}"`}>
  <h1 class="title">Settings</h1>
  <p class="desc">The settings here apply to the whole server.</p>
  <section class="warnings" data-section="warnings">
  <form method="post" action="/immune-roles#warnings" class="block">
    <h2 class="block-header" id="warnings" tabindex="-1"${view.refusal && html` aria-describedby="refusal"`}>Warnings</h2>
    ${view.refusal && html`<div class="block-row"><div class="note" id="refusal" data-error="${view.refusal}">${refusals[view.refusal]}</div></div>`}
    ${view.saved && html`<div class="block-row" role="status"><div class="note note--ok note--inline" data-field="saved">Saved.</div></div>`}
    <input type="hidden" name="version" value="${view.version}">
    <div class="block-row">
      <div class="field" role="group" aria-labelledby="immune-roles-label" aria-describedby="immune-roles-hint">
        <span class="field-label" id="immune-roles-label">Immune roles</span>
        ${picker(view)}
        <span class="field-hint" id="immune-roles-hint">/warn refuses members holding one of these roles. Bots and server admins are always immune.</span>
      </div>
    </div>
    <div class="submit-row"><button type="submit" class="btn btn--cta" data-field="save">Save<span class="visually-hidden"> ${set}</span></button></div>
  </form>
  <div class="block">
    ${changeLogBlock(view.roles, view.changes)}
  </div>
  </section>
</main>`;
