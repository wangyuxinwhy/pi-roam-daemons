// Model a Git install: the host SDK lives outside the plugin's root. Only production
// dependencies go inside it. Never let the test host bundle its own SDK as plugin code.
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const repo = new URL("../", import.meta.url);
export const root = mkdtempSync(join(tmpdir(), "pi-daemons-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const name of readdirSync(repo)) {
	if (/\.(?:tsx?|css|md)$/.test(name) || ["package.json", "plugin.json"].includes(name))
		cpSync(new URL(name, repo), join(root, name));
}
for (const dir of ["std", "delivery", "docs", "dependencies", "check"])
	cpSync(new URL(dir, repo), join(root, dir), { recursive: true, filter: (path) => !path.endsWith(".png") });
for (const name of ["acorn", "typescript", "@types/node", "undici-types"]) {
	const dir = `node_modules/${name}`;
	cpSync(new URL(dir, repo), join(root, dir), { recursive: true, dereference: true });
}
