// Markup that goes into a page as it is. Only the html tag makes one, so any
// other text in a page is escaped.
export type Html = { readonly html: string };

type Part = Html | Html[] | string | number | false | null | undefined;

const entities: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

const render = (part: Part): string =>
	part === false || part == null
		? ""
		: Array.isArray(part)
			? part.map(render).join("")
			: typeof part === "object"
				? part.html
				: String(part).replace(/[&<>"']/g, (c) => entities[c] ?? c);

export const html = (
	strings: TemplateStringsArray,
	...parts: Part[]
): Html => ({
	html: strings
		.map((text, i) => (i ? render(parts[i - 1]) : "") + text)
		.join(""),
});
