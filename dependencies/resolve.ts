import { statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Dependencies } from "../contract.ts";
export function declaredPackage(specifier: string, dependencies: Dependencies) {
	const parts = specifier.split("/");
	const pkg = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
	if (
		!Object.hasOwn(dependencies, pkg) ||
		isBuiltin(specifier) ||
		parts.some((p) => !p || p === "." || p === ".." || p === "node_modules" || /[\\%?#:\0]/.test(p))
	)
		return undefined;
	return pkg;
}
export function packageURL(
	specifier: string,
	dependencies: Dependencies,
	root: string,
	resolve: (name: string) => string,
) {
	const pkg = declaredPackage(specifier, dependencies);
	if (!pkg) throw new Error(`Undeclared or unsupported dependency: ${specifier}`);
	const url = resolve(specifier);
	if (!url.startsWith("file:") || !fileURLToPath(url).startsWith(join(root, "node_modules", pkg) + sep))
		throw new Error(`Import outside the dependency: ${specifier}`);
	if (!statSync(fileURLToPath(url), { throwIfNoEntry: false })?.isFile())
		throw new Error(`Missing dependency entry: ${specifier}`);
	return url;
}
