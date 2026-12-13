// Read once at startup, so a missing variable stops the bot before it logs in.
function required(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set. See .env.example.`);
	return value;
}

export const env = {
	discordToken: required("DISCORD_TOKEN"),
	guildId: required("GUILD_ID"),
	cavApiToken: required("BEARER"),
	// Production sets an address that skips Cloudflare. A value that is not a
	// URL stops the bot here.
	cavApiOrigin: new URL(process.env.CAV_API_BASE_URL || "https://api.7cav.us")
		.origin,
};
