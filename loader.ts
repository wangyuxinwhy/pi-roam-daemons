// 原生可信代码，不是 VM 沙箱。保留宿主模块的对象身份，不从磁盘再次加载一套 SDK。
import { createRequire, isBuiltin, stripTypeScriptTypes } from "node:module";
import { compileFunction } from "node:vm";
import * as roam from "@earendil-works/pi-roam/v1";
import * as documents from "@earendil-works/pi-roam/v1/markdown-documents";
import * as prompt from "@earendil-works/pi-roam/v1/prompt";
import * as server from "@earendil-works/pi-roam/v1/server";
import * as sessions from "@earendil-works/pi-roam/v1/sessions";
import { parse } from "acorn";
import type { Factory } from "./scope.ts";

const root = "@earendil-works/pi-roam/v1";
const modules = new Map<string, object>([
	[root, roam],
	[`${root}/server`, server],
	[`${root}/sessions`, sessions],
	[`${root}/markdown-documents`, documents],
	[`${root}/prompt`, prompt],
]);
export type Instantiate = (log: (...values: unknown[]) => void, signal: AbortSignal) => Promise<Factory>;
type ImportPackage = (specifier: string) => () => Promise<object>;
function resolve(name: string, external?: ImportPackage) {
	if (name.startsWith("node:") && isBuiltin(name))
		return () => createRequire(`${process.cwd()}/daemon.cjs`)(name) as object;
	const api = modules.get(name);
	if (api) return () => api;
	if (external) return external(name);
	throw new Error(`Unsupported module: ${name}. Declare and prepare dependencies first`);
}

// Node 擦除类型；只支持静态 import 与单个 default 导出。每次启动重新执行模块顶层。
export function compile(source: string, filename: string) {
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
	return {
		link(external?: ImportPackage): Instantiate {
			const modules = imports.map((item) => ({ ...item, load: resolve(item.name, external) }));
			return async (log, signal) => {
				const args: unknown[] = [];
				for (const item of modules) {
					signal.throwIfAborted();
					const mod = await item.load();
					for (const key of item.keys) {
						if (key === null) {
							args.push(mod);
							continue;
						}
						if (!Object.hasOwn(mod, key)) throw new Error(`${item.name} does not export ${key}`);
						args.push(Reflect.get(mod, key));
					}
				}
				signal.throwIfAborted();
				const factory = load(...args, { log, info: log, warn: log, error: log, debug: log });
				if (typeof factory !== "function" || factory.constructor.name !== "Function")
					throw new Error("Expected a synchronous factory. Put async work in self.onLive");
				return factory;
			};
		},
	};
}
