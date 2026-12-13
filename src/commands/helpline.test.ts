import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { helplineReply, helplineSections } from "./helpline.ts";

// The card as a member reads it, however it is split across embeds.
const card = helplineReply(null)
	.embeds.map((embed) => embed.description)
	.join("\n");
const resources = helplineSections.flatMap((section) => section.resources);

describe("helpline", () => {
	// A mention notifies only from the content, never from inside an embed.
	it("mentions the member it addresses in the content", () => {
		assert.match(helplineReply("111").content, /<@111>/);
	});

	// Building the mention unconditionally would post a broken "<@>".
	it("mentions nobody when it addresses nobody", () => {
		assert.doesNotMatch(helplineReply(null).content, /<@/);
	});

	// An ephemeral card would hide it from the member it addresses.
	it("posts publicly", () => {
		assert.equal("flags" in helplineReply("111"), false);
	});

	for (const { name, url, contact, accessRoutes } of resources) {
		it(`puts ${name}'s link and routes on the card`, () => {
			assert.ok(card.includes(url), url);
			if (contact) assert.ok(card.includes(contact), contact);
			if (accessRoutes) assert.ok(card.includes(accessRoutes), accessRoutes);
		});
	}

	// Guards the loop above: with every contact gone it would pass by checking nothing.
	it("carries a dial or text route for a crisis line", () => {
		assert.ok(resources.some((resource) => resource.contact));
	});
});
