import { log } from "../log.ts";

const minute = 60_000;

// Runs `sync` until it resolves, while Discord keeps the commands it last
// held. The first failure goes to Sentry, and each wait before a retry is
// twice the last, from `wait` up to `most`.
export async function retrySync(
	sync: () => Promise<void>,
	wait = minute,
	most = 30 * minute,
) {
	for (let tries = 1; ; tries++) {
		try {
			return await sync();
		} catch (err) {
			const level = tries === 1 ? "error" : "warn";
			log[level]("commands_sync_failed", { err, tries, retry_in_ms: wait });
		}
		await new Promise((resolve) => setTimeout(resolve, wait));
		wait = Math.min(2 * wait, most);
	}
}
