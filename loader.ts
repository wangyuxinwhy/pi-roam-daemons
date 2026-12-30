// 原生可信代码，不是 VM 沙箱。保留宿主模块的对象身份，不从磁盘再次加载一套 SDK。
import { createRequire, isBuiltin } from "node:module";
import * as roam from "@earendil-works/pi-roam/v1";
import * as documents from "@earendil-works/pi-roam/v1/markdown-documents";
import * as prompt from "@earendil-works/pi-roam/v1/prompt";
import * as server from "@earendil-works/pi-roam/v1/server";
import * as sessions from "@earendil-works/pi-roam/v1/sessions";
import { compileSource, type hostNames, sdk } from "./compiler.ts";
import type { Factory } from "./scope.ts";

const modules = new Map<string, object>(
	Object.entries({
		[sdk]: roam,
		[`${sdk}/server`]: server,
		[`${sdk}/sessions`]: sessions,
		[`${sdk}/markdown-documents`]: documents,
		[`${sdk}/prompt`]: prompt,
	} satisfies Record<(typeof hostNames)[number], object>),
);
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

export function compile(source: string, filename: string) {
	const { imports, load } = compileSource(source, filename);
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
