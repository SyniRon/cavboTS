// Read once at startup, so a missing variable stops the bot before it logs in.
function required(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set. See .env.example.`);
	return value;
}

export const env = {
	discordToken: required("DISCORD_TOKEN"),
	guildId: required("GUILD_ID"),
};
