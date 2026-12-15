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
	metricsQuery,
	queryClient,
	sessionQuery,
	settingsQuery,
} from "./api.ts";
import { Console } from "./console.tsx";
import { Foxhole } from "./foxhole.tsx";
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
		if (context.session.admin) throw redirect({ to: "/settings" });
		if (context.session.foxholeManager) throw redirect({ to: "/foxhole" });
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

export const router = createRouter({
	routeTree: rootRoute.addChildren([
		signinRoute,
		sessionRoute.addChildren([
			landingRoute,
			settingsRoute,
			foxholeRoute,
			metricsRoute,
		]),
	]),
	context: { queryClient },
	defaultErrorComponent: PanelErrorView,
	defaultNotFoundComponent: NotFound,
});

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}
