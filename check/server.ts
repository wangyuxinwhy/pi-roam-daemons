import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { CheckResult, Definition, Diagnostic } from "../contract.ts";
import { environmentRoot } from "../dependencies/environment.ts";

// One disposable compiler per check. Never send the config, data, caller or process environment.
let active = 0;
export async function checkDefinition(
	saved: Definition,
	source: string,
	cache: string,
	worker: string,
	abort?: AbortSignal,
): Promise<CheckResult> {
	if (active >= 2) throw new Error("Two checks are already running. Try again shortly.");
	active++;
	const { revision, dependencies } = saved;
	const signal = AbortSignal.any([AbortSignal.timeout(20000), ...(abort ? [abort] : [])]);
	try {
		let root: string | undefined;
		try {
			root = await environmentRoot(cache, saved, signal);
		} catch (error) {
			signal.throwIfAborted();
			return {
				revision,
				ok: false,
				diagnostics: [
					{
						severity: "error",
						code: "DAEMON005",
						message:
							error instanceof Error && error.message.startsWith("Dependency cache changed")
								? error.message
								: "Dependency environment unavailable. Prepare dependencies before checking.",
					},
				],
			};
		}
		const entry = pluginFile("check/worker.ts");
		const plugin = dirname(dirname(entry));
		// Pi's worker entry lives in the SDK's dist/ or src/. Read its installed declarations, not a second SDK from npm.
		const sdk = dirname(dirname(worker));
		const modules = dirname(dirname(sdk));
		const roots = [plugin, basename(modules) === "node_modules" ? modules : sdk, ...(root ? [root] : [])];
		const diagnostics = await new Promise<Diagnostic[]>((resolve, reject) => {
			const child = execFile(
				process.execPath,
				[
					"--max-old-space-size=640",
					"--permission",
					...roots.map((path) => `--allow-fs-read=${path}`),
					"--experimental-import-meta-resolve",
					"--disable-warning=ExperimentalWarning",
					entry,
				],
				{
					cwd: plugin,
					env: {},
					signal,
					killSignal: "SIGKILL",
					timeout: 20000,
					maxBuffer: 1024 * 1024,
					encoding: "utf8",
				},
				(error, stdout) => {
					if (error) {
						reject(
							new Error(
								signal.aborted
									? "Check cancelled or timed out"
									: "TypeScript checker failed. Verify the plugin installation and resource limits.",
							),
						);
						return;
					}
					try {
						resolve(JSON.parse(stdout));
					} catch {
						reject(new Error("Invalid checker response"));
					}
				},
			);
			child.stdin?.on("error", () => {}).end(JSON.stringify({ source, dependencies, root, worker }));
		});
		return { revision, ok: !diagnostics.some((d) => d.severity === "error"), diagnostics };
	} finally {
		active--;
	}
}
