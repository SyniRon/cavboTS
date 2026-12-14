import {
	contextLinesIntegration,
	dedupeIntegration,
	init,
	linkedErrorsIntegration,
	nodeContextIntegration,
	onUncaughtExceptionIntegration,
	onUnhandledRejectionIntegration,
} from "@sentry/node";
import { log } from "./log.ts";

// index.ts imports this first, so a failed start, env.ts's throws included,
// reaches Sentry. That is also why it reads process.env and not env.ts. An
// empty SENTRY_DSN sends nothing.
const dsn = process.env.SENTRY_DSN;
// Sentry keeps one release namespace per organization. The sentry job in
// build_and_push.yml creates the same name.
const release = `cavbot2@${process.env.VERSION || "dev"}`;

if (dsn)
	init({
		dsn,
		environment: process.env.APP_ENV,
		release,
		// Errors only. The defaults also record requests, and their URLs carry
		// interaction tokens and the panel's OAuth codes.
		defaultIntegrations: false,
		integrations: [
			linkedErrorsIntegration(),
			dedupeIntegration(),
			nodeContextIntegration(),
			contextLinesIntegration(),
			onUncaughtExceptionIntegration(),
			// An unhandled rejection still ends the process, as without Sentry.
			onUnhandledRejectionIntegration({ mode: "strict" }),
		],
	});

log.info("sentry", { enabled: Boolean(dsn), release });
