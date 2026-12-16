import { QueryClient, queryOptions } from "@tanstack/react-query";
import { hc, type InferRequestType, type InferResponseType } from "hono/client";
import type { PanelApi } from "../../src/panel/server.ts";

const api = hc<PanelApi>("/api");

// A failed call shows its page with Try again, so nothing retries on its
// own. The panel never refetches behind the admin's back, as its pages
// never reloaded themselves, except foxholeQuery while it waits on a run, and
// it and joinersQuery while they wait on the member list.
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

export type MetricsReport = InferResponseType<typeof api.metrics.$get, 200>;

export const metricsQuery = queryOptions({
	queryKey: ["metrics"],
	queryFn: async () => {
		const res = await api.metrics.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

export type JoinersReport = InferResponseType<typeof api.joiners.$get, 200>;

// A partial member list answers 503 with its progress, which the page shows
// while it asks again.
export const joinersQuery = (week: string | undefined) =>
	queryOptions({
		queryKey: ["joiners", week],
		queryFn: async () => {
			const res = await api.joiners.$get({ query: { week } });
			return res.status === 200 || res.status === 503
				? res.json()
				: failed(res);
		},
		refetchInterval: ({ state: { data } }) =>
			data && "memberList" in data ? 5000 : false,
	});

export type HubsPage = InferResponseType<typeof api.hubs.$get, 200>;

export const hubsQuery = queryOptions({
	queryKey: ["hubs"],
	queryFn: async () => {
		const res = await api.hubs.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

// The page as it stands now. A fetch begun earlier could hold the older page,
// so this one replaces it.
export async function refreshHubs() {
	await queryClient.refetchQueries(
		{ queryKey: hubsQuery.queryKey },
		{ throwOnError: true },
	);
	return queryClient.ensureQueryData(hubsQuery);
}

type HubBody<Call extends "create" | "register" | "update" | "remove"> =
	InferRequestType<(typeof api.hubs)[Call]["$post"]>["json"];

export async function createHub(json: HubBody<"create">) {
	const res = await api.hubs.create.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function registerHub(json: HubBody<"register">) {
	const res = await api.hubs.register.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function updateHub(json: HubBody<"update">) {
	const res = await api.hubs.update.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function removeHub(json: HubBody<"remove">) {
	const res = await api.hubs.remove.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveModeratorRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api.hubs.moderators.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveImmuneRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["immune-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveAoRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["ao-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveJoinersGroups(json: {
	version: number;
	groupIds: number[];
}) {
	const res = await api["joiners-groups"].$put({ json });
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

const foxhole = api.foxhole;

export type FoxholePage = InferResponseType<typeof foxhole.$get, 200>;
export type FoxholeWait = InferResponseType<typeof foxhole.$get, 503>;
export type PreviewBody = InferRequestType<
	typeof foxhole.preview.$post
>["json"];
export type Preview = InferResponseType<typeof foxhole.preview.$post, 200>;
export type ActionBody = InferRequestType<typeof foxhole.actions.$post>["json"];

// A partial member list answers 503 with its progress, which the page shows
// while it asks again. A running action's progress is asked for every 3 s.
export const foxholeQuery = queryOptions({
	queryKey: ["foxhole"],
	queryFn: async () => {
		const res = await foxhole.$get();
		return res.status === 200 || res.status === 503 ? res.json() : failed(res);
	},
	refetchInterval: ({ state: { data } }) =>
		!data ? false : "refused" in data ? 5000 : data.running ? 3000 : false,
});

export async function saveFoxholeNote(
	memberId: string,
	json: { before: string; note: string },
) {
	const res = await foxhole.notes[":memberId"].$put({
		param: { memberId },
		json,
	});
	if (
		res.status === 200 ||
		res.status === 409 ||
		res.status === 422 ||
		res.status === 503
	)
		return res.json();
	return failed(res);
}

export async function saveApprovals(json: {
	op: "approve" | "clear";
	memberIds: string[];
}) {
	const res = await foxhole.approvals.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 503)
		return res.json();
	return failed(res);
}

export async function previewAction(json: PreviewBody) {
	const res = await foxhole.preview.$post({ json });
	if (
		res.status === 200 ||
		res.status === 422 ||
		res.status === 502 ||
		res.status === 503
	)
		return res.json();
	return failed(res);
}

export async function startAction(json: ActionBody) {
	const res = await foxhole.actions.$post({ json });
	if (
		res.status === 200 ||
		res.status === 409 ||
		res.status === 422 ||
		res.status === 503
	)
		return res.json();
	return failed(res);
}

export async function stopAction(reportId: number) {
	const res = await foxhole.stop.$post({ json: { reportId } });
	if (res.status === 200 || res.status === 409) return res.json();
	return failed(res);
}
