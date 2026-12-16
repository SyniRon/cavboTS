import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	type AudioPacket,
	createAudioPlayer,
	createAudioResource,
	entersState,
	joinVoiceChannel,
	StreamType,
	VoiceConnectionDisconnectReason,
	type VoiceConnectionState,
	VoiceConnectionStatus,
} from "@discordjs/voice";
import {
	Client,
	Events,
	GatewayIntentBits,
	type Guild,
	type VoiceState,
} from "discord.js";
import { env } from "../env.ts";
import { watchGateway } from "../gatewayWatch.ts";
import { log } from "../log.ts";
import {
	connectLimit,
	type Recording,
	type RecordingEvent,
	startRecording,
	type Voice,
} from "./recorder.ts";

// The recorder accounts, and the one place that knows @discordjs/voice.

const chimeFile = fileURLToPath(new URL("chime.ogg", import.meta.url));

// A token starts with its account's ID, so Temp VC knows a recorder that
// never logged in.
const accountId = (token: string) =>
	Buffer.from(token.split(".")[0] ?? "", "base64").toString();

const networkingOf = (state: VoiceConnectionState) =>
	"networking" in state ? state.networking : undefined;

async function joinVoice(
	guild: Guild,
	channelId: string,
	recorder: number,
): Promise<Voice> {
	const { client } = guild;
	const me = client.user.id;
	const line = { recorder, channel_id: channelId };
	const self = { channelId, selfDeaf: false, selfMute: false };
	const connection = joinVoiceChannel({
		...self,
		guildId: guild.id,
		group: me,
		adapterCreator: guild.voiceAdapterCreator,
		// Tells of an encryption restart, which has no event.
		debug: true,
	});
	const leave = () => {
		if (connection.state.status !== VoiceConnectionStatus.Destroyed)
			connection.destroy();
	};
	connection.on("error", (err) =>
		log.warn("voice_connection_error", { ...line, err }),
	);
	try {
		await entersState(connection, VoiceConnectionStatus.Ready, connectLimit);
	} catch (err) {
		leave();
		throw err;
	}

	let stopListening = () => {};
	return {
		listen(events) {
			let closeCode: number | undefined;
			// Ahead of the library's own listener, which starts a rejoin.
			const readCloseCode = (state: VoiceConnectionState) =>
				networkingOf(state)?.prependOnceListener("close", (code: number) => {
					closeCode = code;
				});

			function changed(
				before: VoiceConnectionState,
				after: VoiceConnectionState,
			) {
				const sameServer = networkingOf(before) === networkingOf(after);
				if (!sameServer) readCloseCode(after);
				if (before.status === after.status) return;
				switch (after.status) {
					case VoiceConnectionStatus.Ready:
						return events.ready();
					case VoiceConnectionStatus.Destroyed:
						return events.closed();
					case VoiceConnectionStatus.Connecting:
						return events.dropped(
							sameServer ? "socket_closed" : "new_server",
							sameServer,
						);
					case VoiceConnectionStatus.Signalling:
						return events.dropped(
							closeCode ? `closed_${closeCode}` : "rejoin",
							false,
						);
					case VoiceConnectionStatus.Disconnected:
						return events.dropped(
							after.reason === VoiceConnectionDisconnectReason.WebSocketClose
								? `closed_${after.closeCode}`
								: after.reason ===
										VoiceConnectionDisconnectReason.EndpointRemoved
									? "server_removed"
									: "gateway_offline",
							false,
						);
				}
			}

			const { receiver } = connection;
			function follow(userId: string) {
				if (receiver.subscriptions.has(userId)) return;
				receiver
					.subscribe(userId)
					.on("data", (packet: AudioPacket) =>
						events.packet(
							{
								id: userId,
								name: guild.members.cache.get(userId)?.displayName ?? userId,
							},
							packet,
						),
					)
					// It ends this subscription. The speaker's next word starts another.
					.on("error", (err) =>
						log.warn("voice_packet_unreadable", { ...line, err }),
					);
			}

			const tellSelf = ({ channelId, serverDeaf }: VoiceState) =>
				events.self({ channelId, deaf: serverDeaf ?? false });
			const stateChanged = (_: VoiceState, state: VoiceState) => {
				if (state.id === me && state.guild.id === guild.id) tellSelf(state);
			};

			stopListening = () => {
				client.off(Events.VoiceStateUpdate, stateChanged);
				connection.off("stateChange", changed);
			};
			client.on(Events.VoiceStateUpdate, stateChanged);
			connection.on("stateChange", changed);
			connection.on("error", (err) => {
				if ("code" in err && err.code === "ENOTFOUND") events.serverNotFound();
			});
			connection.on("debug", (message) => {
				if (message.includes("Invalidating transition")) events.repaired();
			});
			receiver.speaking.on("start", follow);

			readCloseCode(connection.state);
			for (const userId of receiver.speaking.users.keys()) follow(userId);
			const state = guild.voiceStates.cache.get(me);
			if (state) tellSelf(state);
		},
		chime() {
			const player = createAudioPlayer();
			player.on("error", (err) => log.warn("chime_failed", { ...line, err }));
			connection.subscribe(player);
			player.play(
				createAudioResource(createReadStream(chimeFile), {
					inputType: StreamType.OggOpus,
				}),
			);
		},
		rejoin: () => void connection.rejoin(self),
		leave() {
			stopListening();
			leave();
		},
	};
}

// `place` is its position in RECORDER_TOKENS, from 1.
function createRecorder(token: string, place: number) {
	const client = new Client({
		intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
	});
	watchGateway(client, { recorder: place });
	client.once(Events.ClientReady, ({ user }) =>
		log.info("recorder_ready", { recorder: place, user: user.tag }),
	);

	let busy = false;
	let recording: Recording | undefined;
	const guild = () =>
		client.isReady() ? client.guilds.cache.get(env.guildId) : undefined;

	return {
		id: accountId(token),
		free: () => !busy && (guild()?.available ?? false),

		// Joins a channel, plays the chime and records into `dir`. Rejects if it
		// can't, and then the recorder is free again.
		async record(
			channelId: string,
			dir: string,
			hear: (event: RecordingEvent) => void,
		) {
			const from = guild();
			if (busy || !from) throw new Error(`recorder ${place} is not free`);
			busy = true;
			try {
				recording = await startRecording(
					{ channelId, dir, recorder: place },
					async () => {
						const voice = await joinVoice(from, channelId, place);
						return {
							...voice,
							leave() {
								voice.leave();
								busy = false;
							},
						};
					},
					hear,
				);
				return recording;
			} catch (err) {
				busy = false;
				throw err;
			}
		},

		// A bad token costs its own recorder alone.
		async logIn() {
			try {
				await client.login(token);
			} catch (err) {
				log.error("recorder_login_failed", { recorder: place, err });
			}
		},
		async logOut() {
			await recording?.stop();
			await client.destroy();
		},
	};
}

const all = env.recorderTokens.map((token, i) => createRecorder(token, i + 1));

export const recorders = {
	has: (userId: string) => all.some(({ id }) => id === userId),
	// Logged in and not recording.
	free: () => all.filter((recorder) => recorder.free()),
	logIn: () => Promise.all(all.map((recorder) => recorder.logIn())),
	logOut: () => Promise.all(all.map((recorder) => recorder.logOut())),
};
