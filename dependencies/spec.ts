import type { Dependencies } from "../contract.ts";

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const exact = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?$/;
function pinned(value: unknown) {
	if (typeof value !== "string" || value.length > 128) return false;
	const match = exact.exec(value);
	return (
		!!match &&
		match.slice(1, 4).every((n) => Number.isSafeInteger(Number(n))) &&
		!match[4]?.split(".").some((id) => /^0\d+$/.test(id))
	);
}

// Used by the editor for feedback and by the server at every trust boundary.
export function dependenciesOf(value: unknown): Dependencies {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a dependency map");
	const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	if (entries.length > 64) throw new Error("At most 64 direct dependencies");
	for (const [name, version] of entries) {
		if (
			name.length > 214 ||
			!packageName.test(name) ||
			name.split("/").includes("node_modules") ||
			name === "constructor" ||
			name === "@earendil-works/pi-roam" ||
			name === "@earendil-works/chord"
		)
			throw new Error(`Unsupported package name: ${name.slice(0, 214)}`);
		if (!pinned(version)) throw new Error(`${name}: expected an exact npm version, e.g. 1.2.3`);
	}
	return Object.fromEntries(entries);
}
