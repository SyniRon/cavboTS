// Read once at startup, so a missing variable stops the bot before it logs in.
function required(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set. See .env.example.`);
	return value;
}

// A DSN that does not parse would reach the logs in the URL error, password
// and all.
function dsn(name: string): string {
	const value = required(name);
	if (!URL.canParse(value)) throw new Error(`${name} does not parse as a URL.`);
	return value;
}

export const env = {
	discordToken: required("DISCORD_TOKEN"),
	guildId: required("GUILD_ID"),
	cavApiToken: required("BEARER"),
	botDbDsn: dsn("BOT_DB_DSN"),
	// Production sets an address that skips Cloudflare. A value that does not
	// parse as a URL stops the bot here. Any path in it is dropped.
	cavApiOrigin: new URL(process.env.CAV_API_BASE_URL || "https://api.7cav.us")
		.origin,
};
