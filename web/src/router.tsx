import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Outlet,
	redirect,
} from "@tanstack/react-router";
import {
	foxholeQuery,
	frameQuery,
	hubsQuery,
	joinersQuery,
	metricsQuery,
	queryClient,
	sessionQuery,
	settingsQuery,
} from "./api.ts";
import { Console } from "./console.tsx";
import { hideFailure, PanelError } from "./failure.tsx";
import { Foxhole } from "./foxhole.tsx";
import { AddHub } from "./hubAdd.tsx";
import { FirstHub, Hubs, Moderators, PickedHub, RemovedHub } from "./hubs.tsx";
import { Joiners, joinersSearch } from "./joiners.tsx";
import { Metrics } from "./metrics.tsx";
import { Settings } from "./settings.tsx";
import { Signin, signinSearch } from "./signin.tsx";
import { NoAccess, NotFound, PanelErrorView } from "./status.tsx";

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
	beforeLoad: ({ context }) => context.queryClient.ensureQueryData(frameQuery),
	component: () => (
		<Console>
			<Outlet />
		</Console>
	),
});

const signinRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/signin",
	validateSearch: signinSearch,
	component: function SigninPage() {
		return <Signin {...signinRoute.useSearch()} />;
	},
});

// Every page past sign-in. A call the session can't make answers 401, and
// the error page sends the browser to sign in.
const sessionRoute = createRoute({
	getParentRoute: () => rootRoute,
	id: "session",
	beforeLoad: async ({ context }) => ({
		session: await context.queryClient.ensureQueryData(sessionQuery),
	}),
});

const landingRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/",
	beforeLoad: ({ context }) => {
		if (context.session.admin) throw redirect({ to: "/hubs" });
		if (context.session.foxholeManager) throw redirect({ to: "/foxhole" });
		if (context.session.joinersViewer) throw redirect({ to: "/joiners" });
	},
	component: NoAccess,
});

const settingsRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/settings",
	// Fresh on every load, Try again included.
	loader: ({ context }) => context.queryClient.fetchQuery(settingsQuery),
	component: Settings,
});

const hubsRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/hubs",
	// Fresh on every pick from the list too, since Discord changes under it.
	shouldReload: true,
	loader: ({ context }) => context.queryClient.fetchQuery(hubsQuery),
	component: Hubs,
});

const firstHubRoute = createRoute({
	getParentRoute: () => hubsRoute,
	path: "/",
	component: FirstHub,
});

const addHubRoute = createRoute({
	getParentRoute: () => hubsRoute,
	path: "/new",
	component: AddHub,
});

const moderatorsRoute = createRoute({
	getParentRoute: () => hubsRoute,
	path: "/moderators",
	component: Moderators,
});

const hubRoute = createRoute({
	getParentRoute: () => hubsRoute,
	path: "/$hubId",
	component: function HubPage() {
		return <PickedHub {...hubRoute.useParams()} />;
	},
});

const removedHubRoute = createRoute({
	getParentRoute: () => hubsRoute,
	path: "/removed/$hubId",
	component: function RemovedHubPage() {
		return <RemovedHub {...removedHubRoute.useParams()} />;
	},
});

const foxholeRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/foxhole",
	loader: ({ context }) => context.queryClient.fetchQuery(foxholeQuery),
	component: Foxhole,
});

const metricsRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/metrics",
	loader: ({ context }) => context.queryClient.fetchQuery(metricsQuery),
	component: Metrics,
});

const joinersRoute = createRoute({
	getParentRoute: () => sessionRoute,
	path: "/joiners",
	validateSearch: joinersSearch,
	loaderDeps: ({ search: { week } }) => ({ week }),
	// Fresh on every pick of an AO too, since members join under it.
	shouldReload: true,
	loader: ({ context, deps }) =>
		context.queryClient.fetchQuery(joinersQuery(deps.week)),
	component: function JoinersPage() {
		return <Joiners {...joinersRoute.useSearch()} />;
	},
});

export const router = createRouter({
	routeTree: rootRoute.addChildren([
		signinRoute,
		sessionRoute.addChildren([
			landingRoute,
			hubsRoute.addChildren([
				firstHubRoute,
				addHubRoute,
				moderatorsRoute,
				hubRoute,
				removedHubRoute,
			]),
			settingsRoute,
			foxholeRoute,
			metricsRoute,
			joinersRoute,
		]),
	]),
	context: { queryClient },
	// Plain strings. The router's own parser reads a role ID as a number, which
	// can't hold one.
	parseSearch: (search) => Object.fromEntries(new URLSearchParams(search)),
	stringifySearch: (search) => {
		const given = Object.entries(search).filter(([, v]) => v !== undefined);
		return given.length ? `?${new URLSearchParams(given)}` : "";
	},
	defaultErrorComponent: PanelErrorView,
	// A 401 shows the sign-in in place of the page, so the rail stops naming
	// the user. A session call that is still fetching ends with no user
	// anyway, and resetting it would cancel it.
	defaultOnCatch: (error) => {
		if (error instanceof PanelError && error.status === 401)
			void queryClient.resetQueries({
				queryKey: sessionQuery.queryKey,
				fetchStatus: "idle",
			});
	},
	defaultNotFoundComponent: NotFound,
});

// A failure's toast speaks of the page it happened on.
router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
	if (pathChanged) hideFailure();
});

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}
