// Pure compilation shared with the checker. Linking and invoking the result are separate.
import { stripTypeScriptTypes } from "node:module";
import { compileFunction } from "node:vm";
import { parse } from "acorn";
export const sdk = "@earendil-works/pi-roam/v1";
export const hostNames = [
	sdk,
	`${sdk}/server`,
	`${sdk}/sessions`,
	`${sdk}/markdown-documents`,
	`${sdk}/prompt`,
] as const;
// Node 擦除类型；只支持静态 import 与单个 default 导出。每次启动重新执行模块顶层。
export function compileSource(source: string, filename: string) {
	const js = stripTypeScriptTypes(source, { mode: "strip", sourceUrl: filename });
	const ast = parse(js, { ecmaVersion: "latest", sourceType: "module" });
	const names: string[] = [];
	const imports: { name: string; keys: (string | null)[] }[] = [];
	let result = "",
		body = "",
		last = 0;
	for (const node of ast.body) {
		body += js.slice(last, node.start);
		last = node.end;
		if (node.type === "ImportDeclaration") {
			const name = String(node.source.value);
			const keys = node.specifiers.map((spec) => {
				names.push(spec.local.name);
				if (spec.type === "ImportNamespaceSpecifier") return null;
				if (spec.type === "ImportDefaultSpecifier") return name.startsWith("node:") ? null : "default";
				return spec.imported.type === "Identifier" ? spec.imported.name : String(spec.imported.value);
			});
			imports.push({ name, keys });
			body += js.slice(node.start, node.end).replace(/[^\n]/g, " ");
		} else if (node.type === "ExportDefaultDeclaration") {
			const decl = node.declaration;
			if (decl.type === "FunctionDeclaration" && decl.id) {
				body += js.slice(decl.start, decl.end);
				result = decl.id.name;
			} else {
				body += `const __daemonMain=(${js.slice(decl.start, decl.end)});`;
				result = "__daemonMain";
			}
		} else body += js.slice(node.start, node.end);
	}
	if (!result) throw new Error("Expected export default function main(self, scope) { … }");
	const load = compileFunction(`"use strict";${body}\nreturn ${result};`, [...names, "console"], { filename });
	return { imports, load };
}
