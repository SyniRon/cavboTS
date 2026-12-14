import { QueryClient, queryOptions } from "@tanstack/react-query";
import { hc } from "hono/client";
import type { PanelApi } from "../../src/panel/server.ts";

const api = hc<PanelApi>("/api");

// A failed call shows its page with Try again, so nothing retries on its
// own. The panel never refetches behind the admin's back, as its pages
// never reloaded themselves.
export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			retry: false,
			refetchOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		},
	},
});

// A call the panel answered with something but success. A 401 asks the
// browser to sign in again, with the cause the panel gave.
export class PanelError extends Error {
	readonly status: number;
	readonly signinCause?: string;
	constructor(status: number, signinCause?: string) {
		super(`The panel answered ${status}`);
		this.status = status;
		this.signinCause = signinCause;
	}
}

async function failed(res: {
	status: number;
	json(): Promise<unknown>;
}): Promise<never> {
	if (res.status !== 401) throw new PanelError(res.status);
	// The session is over, so the rail stops naming its user. A session
	// call that is still fetching ends with no user anyway, and resetting it
	// would cancel it.
	await queryClient.resetQueries({
		queryKey: ["session"],
		fetchStatus: "idle",
	});
	const body = await res.json().catch(() => undefined);
	const cause =
		typeof body === "object" &&
		body !== null &&
		"cause" in body &&
		typeof body.cause === "string"
			? body.cause
			: undefined;
	throw new PanelError(401, cause);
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

export async function saveRankRoles(json: {
	version: number;
	ranks: Record<string, string>;
	discharged: string | null;
	confirmed?: number | null;
}) {
	const res = await api["rank-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveFoxholeGroup(json: {
	version: number;
	groupId: number;
}) {
	const res = await api["foxhole-group"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export const foxholeQuery = queryOptions({
	queryKey: ["foxhole"],
	queryFn: async () => {
		const res = await api.foxhole.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});
