import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type } from "arktype";
import { captureFiles, type Speaker } from "./capture.ts";
import {
	oggOpusTrack,
	packetSamples,
	readPages,
	silence,
	silenceSamples,
} from "./ogg.ts";

// Builds a recording's tracks from its capture, by the rules of Craig's
// oggsplit. Speech runs on packet after packet, so jitter in the arrivals is
// not heard. Arrival times place it again after a pause, since Discord
// renumbers the RTP timestamps on each new voice connection.

// How far speech may run from its arrival times before they place it again.
const maxDrift = 25 * silenceSamples;
// Opus packets under this many bytes hold no speech.
const minSpeech = 8;
const writeSize = 1 << 16;

const SpeakerLine = type("string.json.parse").to({
	stream: "number",
	id: "string",
	name: "string",
});

export const trackPath = (dir: string, speakerId: string) =>
	join(dir, `${speakerId}.ogg`);

async function startTrack(path: string) {
	const file = await open(path, "w");
	const ogg = oggOpusTrack();
	let pending = [ogg.headers()];
	let size = 0;
	// Where the last speech packet arrived. Undefined after a pause.
	let last: number | undefined;

	function add(packet: Buffer) {
		const page = ogg.add(packet);
		if (!page) return;
		pending.push(page);
		size += page.length;
	}
	async function write() {
		const bytes = Buffer.concat(pending);
		pending = [];
		size = 0;
		await file.appendFile(bytes);
	}

	return {
		async place(packet: Buffer, at: number) {
			if (packet.length < minSpeech) {
				last = undefined;
				return;
			}
			const behind = at - ogg.position;
			if (behind < -25 * packetSamples(packet)) return;
			if (last === undefined || at > last + maxDrift || behind > maxDrift)
				while (at - ogg.position >= silenceSamples) add(silence);
			// The packet is a view of the read buffer, which a page would keep alive.
			add(Buffer.from(packet));
			last = at;
			if (size >= writeSize) await write();
		},
		async end() {
			// A player refuses a track with no packet in it.
			if (ogg.position === 0) add(silence);
			pending.push(ogg.end());
			await write();
		},
		close: () => file.close(),
	};
}

// Writes one track per speaker beside the capture, and returns the speakers.
// It can run again, over the tracks of a build that did not finish.
export async function buildTracks(dir: string): Promise<Speaker[]> {
	const files = captureFiles(dir);
	const speakers = (await readFile(files.speakers, "utf8"))
		.split("\n")
		.flatMap((line) => {
			// A crash can cut the last line short, before any of its packets.
			const speaker = SpeakerLine(line);
			return speaker instanceof type.errors ? [] : [speaker];
		});
	const tracks = new Map<number, Awaited<ReturnType<typeof startTrack>>>();
	try {
		for (const { stream, id } of speakers)
			tracks.set(stream, await startTrack(trackPath(dir, id)));
		// Every track starts at the first packet anyone sent.
		let start: number | undefined;
		for await (const { stream, position, packet } of readPages(files.data)) {
			if (!packet.length) continue;
			start ??= position;
			await tracks.get(stream)?.place(packet, Math.max(0, position - start));
		}
		for (const track of tracks.values()) await track.end();
	} finally {
		for (const track of tracks.values()) await track.close();
	}
	return speakers.map(({ id, name }) => ({ id, name }));
}
