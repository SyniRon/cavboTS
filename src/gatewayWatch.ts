import { log } from "./log.ts";

// Watches the bot's gateway session for a gateway outage (GLOSSARY.md).
// discord.js retries a dropped connection by itself and tells only its debug
// log when a try fails, so no other line reaches Sentry.

// A Discord blip reconnects in seconds, so a session still off after a
// minute is an outage worth paging for.
const offlineAfter = 60_000;

export function createGatewayWatch() {
	let timer: NodeJS.Timeout | undefined;
	let reported = false;

	return {
		// Starts an outage. One under way goes on, and its delay runs from its
		// start however many reconnects fail after it.
		offline() {
			if (timer || reported) return;
			timer = setTimeout(() => {
				timer = undefined;
				reported = true;
				log.error("gateway_offline", { offline_after_ms: offlineAfter });
			}, offlineAfter);
		},

		// Ends an outage on READY or RESUMED.
		online() {
			clearTimeout(timer);
			timer = undefined;
			if (!reported) return;
			reported = false;
			log.info("gateway_back_online");
		},
	};
}

export const gatewayWatch = createGatewayWatch();
