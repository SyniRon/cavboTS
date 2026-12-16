import { spawn } from "node:child_process";
import { once } from "node:events";

// Mixes tracks into one Ogg Opus file with ffmpeg. As in Craig it runs at a
// low priority, so it takes no time from a recorder.
export async function mix(tracks: readonly string[], path: string) {
	const ffmpeg = spawn(
		"nice",
		[
			...["-n", "10", "ffmpeg"],
			...["-nostdin", "-loglevel", "error", "-y"],
			...tracks.flatMap((track) => ["-i", track]),
			"-filter_complex",
			`amix=inputs=${tracks.length}:duration=longest:normalize=0`,
			...["-c:a", "libopus", "-b:a", "64k", "-f", "ogg", path],
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);
	let said = "";
	ffmpeg.stderr.setEncoding("utf8").on("data", (text: string) => {
		said = (said + text).slice(-1000);
	});
	const [code] = await once(ffmpeg, "close");
	if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${said}`);
}
