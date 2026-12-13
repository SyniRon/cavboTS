import { queryOptions } from "@tanstack/react-query";
import { hc } from "hono/client";
import type { Cause, PanelApi } from "../../src/panel/server.ts";

const api = hc<PanelApi>("/api");

// A call the panel answered with something but success. A 401 asks the
// browser to sign in again, for `signinCause`.
export class PanelError extends Error {
	readonly status: number;
	readonly signinCause?: Cause;
	constructor(status: number, signinCause?: Cause) {
		super(`The panel answered ${status}`);
		this.status = status;
		this.signinCause = signinCause;
	}
}

async function failed(res: {
	status: number;
	json(): Promise<unknown>;
}): Promise<never> {
	const body = res.status === 401 ? await res.json().catch(() => ({})) : {};
	const cause =
		typeof body === "object" && body && "cause" in body
			? (body.cause as Cause)
			: undefined;
	throw new PanelError(res.status, cause);
}

export const frameQuery = queryOptions({
	queryKey: ["frame"],
	queryFn: async () => {
		const res = await api.frame.$get();
		return res.ok ? res.json() : failed(res);
	},
	staleTime: Number.POSITIVE_INFINITY,
});

export const sessionQuery = queryOptions({
	queryKey: ["session"],
	queryFn: async () => {
		const res = await api.session.$get();
		return res.ok ? res.json() : failed(res);
	},
});

export const settingsQuery = queryOptions({
	queryKey: ["settings"],
	queryFn: async () => {
		const res = await api.settings.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

export async function saveImmuneRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["immune-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}
