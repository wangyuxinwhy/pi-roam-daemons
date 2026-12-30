import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { Definition, Dependencies, DependencyLock } from "../contract.ts";
import { dependenciesOf } from "./spec.ts";

const exec = promisify(execFile);
const installations = new Map<string, Promise<void>>();
const registry = "https://registry.npmjs.org/";
const bridge = `export const resolve = name => import.meta.resolve(name);
export const load = url => import(url);\n`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const location = (cache: string) => join(cache, "local.daemons", "environments");
const identity = (lockfile: string, npm: string) =>
	sha(JSON.stringify([1, process.platform, process.arch, process.version, npm, lockfile]));

// No npmrc, auth variables, lifecycle scripts, alternate registries or local sources.
async function npmAt(cwd: string, cache: string, signal: AbortSignal) {
	const env = {
		PATH: [process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter),
		HOME: cwd,
		npm_config_userconfig: join(cwd, "empty-user"),
		npm_config_globalconfig: join(cwd, "empty-global"),
		npm_config_cache: join(cache, "local.daemons", "npm"),
		npm_config_update_notifier: "false",
	};
	async function run(args: string[]) {
		try {
			const { stdout } = await exec("npm", args, { cwd, env, signal, timeout: 90000, maxBuffer: 1024 * 1024 });
			return stdout.trim();
		} catch (e) {
			signal.throwIfAborted();
			const code = (e as NodeJS.ErrnoException).code;
			if (code === "ENOENT") throw new Error("npm not found on the Pi server PATH");
			const reason =
				String(e).match(/npm (?:error|ERR!) code ([A-Z0-9_]+)/)?.[1] ?? "check network and package versions";
			throw new Error(`npm ${args[0]} failed: ${reason}`);
		}
	}
	const version = await run(["--version"]);
	const [major, minor] = version.split(".").map(Number);
	if (!((major === 11 && minor! >= 19) || major === 12))
		throw new Error(`Need npm 11.19+ or 12 on the Pi server (found ${version})`);
	const flags = [
		`--registry=${registry}`,
		"--ignore-scripts",
		"--no-bin-links",
		"--no-fund",
		"--no-audit",
		"--fetch-retries=1",
		"--allow-git=none",
		"--allow-directory=none",
		"--allow-file=none",
		"--allow-remote=none",
	];
	return {
		version,
		resolve: () => run(["install", "--package-lock-only", ...flags]),
		install: () => run(["ci", ...flags]),
	};
}

export function checkLock(lockfile: string, deps: Dependencies) {
	if (Buffer.byteLength(lockfile) > 524288) throw new Error("Lockfile exceeds 512 KiB");
	const lock = JSON.parse(lockfile);
	const packages: Record<
		string,
		{
			version?: string;
			resolved?: string;
			integrity?: string;
			link?: boolean;
			hasInstallScript?: boolean;
			dependencies?: Dependencies;
		}
	> = lock.packages;
	if (
		lock.lockfileVersion !== 3 ||
		JSON.stringify(dependenciesOf(packages?.[""]?.dependencies)) !== JSON.stringify(dependenciesOf(deps))
	)
		throw new Error("Lockfile does not match the declaration");
	for (const [name, version] of Object.entries(deps))
		if (packages[`node_modules/${name}`]?.version !== version) throw new Error(`Missing exact lock for ${name}`);
	for (const [path, pkg] of Object.entries(packages)) {
		if (!path) continue;
		if (
			!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*\/?)+$/.test(path) ||
			pkg.link ||
			!pkg.resolved?.startsWith(registry) ||
			!/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity ?? "")
		)
			throw new Error(`Unsupported lock entry: ${path}`);
		if (pkg.hasInstallScript) throw new Error(`Install scripts are not supported: ${path}`);
	}
	return Object.keys(packages).length - 1;
}

// Seal the actual files, including the ESM bridge. Reject symlinks and native addons.
async function fingerprint(root: string, signal: AbortSignal) {
	const hash = createHash("sha256");
	async function visit(path: string) {
		const entries = await readdir(join(root, path), { withFileTypes: true });
		for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
			signal.throwIfAborted();
			const file = join(path, entry.name);
			if (file === ".seal") continue;
			if (entry.isDirectory()) {
				await visit(file);
				continue;
			}
			if (!entry.isFile() || file.endsWith(".node")) throw new Error(`Unsupported dependency file: ${file}`);
			const content = createHash("sha256");
			for await (const chunk of createReadStream(join(root, file), { signal })) content.update(chunk);
			hash.update(JSON.stringify([file, content.digest("hex")]));
		}
	}
	await visit("");
	return hash.digest("hex");
}

async function exists(path: string) {
	try {
		return (await stat(path)).isDirectory();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

// The lock lives in the durable definition. The cache can be rebuilt without re-resolving it.
export async function prepareEnvironment(cache: string, definition: Definition, signal: AbortSignal) {
	const dependencies = dependenciesOf(definition.dependencies);
	for (const name of Object.keys(dependencies))
		if (isBuiltin(name)) throw new Error(`Use node:${name} instead of declaring a built-in`);
	if (!Object.keys(dependencies).length) return { lock: null, cached: true };
	const base = location(cache);
	await mkdir(base, { recursive: true, mode: 0o700 });
	const dir = await mkdtemp(join(base, ".build-"));
	try {
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({ name: "daemon-environment", version: "1.0.0", private: true, dependencies }),
		);
		const npm = await npmAt(dir, cache, signal);
		const file = join(dir, "package-lock.json");
		if (definition.lock) await writeFile(file, definition.lock.lockfile);
		else await npm.resolve();
		const lockfile = await readFile(file, "utf8");
		const total = checkLock(lockfile, dependencies);
		const id = identity(lockfile, npm.version);
		const dest = join(base, id);
		// One install per graph. Each waiter keeps its own cancellation and can retry a lost race.
		while (installations.has(dest)) {
			await awaitWithContext(installations.get(dest)!, withAbortSignal(signal, BACKGROUND_CONTEXT));
		}
		signal.throwIfAborted();
		const published = async () => {
			if (await exists(dest)) return true;
			await npm.install();
			await writeFile(join(dir, "entry.mjs"), bridge);
			const tree = await fingerprint(dir, signal);
			if (definition.lock?.id === id && definition.lock.tree !== tree)
				throw new Error("Restored dependency files differ from the approved lock");
			await writeFile(join(dir, ".seal"), tree);
			signal.throwIfAborted();
			try {
				await rename(dir, dest);
				return false;
			} catch (error) {
				if (!(await exists(dest))) throw error;
				return true;
			}
		};
		const pending = published();
		installations.set(
			dest,
			pending.then(
				() => {},
				() => {},
			),
		);
		let cached: boolean;
		try {
			cached = await pending;
		} finally {
			installations.delete(dest);
		}
		const tree = await readFile(join(dest, ".seal"), "utf8");
		const lock = { id, npm: npm.version, tree, total, lockfile };
		if (cached) await verify(dest, lock, signal);
		if (definition.lock?.id === id && definition.lock.tree !== tree)
			throw new Error("Restored dependency files differ from the approved lock");
		return { lock, cached };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function verify(dir: string, lock: DependencyLock, signal: AbortSignal) {
	if (
		(await readFile(join(dir, "entry.mjs"), "utf8")) !== bridge ||
		(await readFile(join(dir, "package-lock.json"), "utf8")) !== lock.lockfile ||
		(await fingerprint(dir, signal)) !== lock.tree
	)
		throw new Error("Dependency cache changed; remove the damaged environment and prepare again");
}

export async function openEnvironment(cache: string, definition: Definition, signal: AbortSignal) {
	const { dependencies, lock } = definition;
	if (!Object.keys(dependencies).length) return undefined;
	if (!lock || identity(lock.lockfile, lock.npm) !== lock.id) throw new Error("Prepare dependencies before starting");
	checkLock(lock.lockfile, dependencies);
	const dir = join(location(cache), lock.id);
	try {
		await verify(dir, lock, signal);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT")
			throw new Error("Dependency cache missing. Prepare dependencies again");
		throw e;
	}
	const root = await realpath(dir);
	// Chord evaluates the plugin itself as a VM script. A real .mjs entry uses Node's import conditions, including ESM-only packages.
	const entry = createRequire(join(root, "package.json"))("./entry.mjs") as {
		resolve(name: string): string;
		load(url: string): Promise<object>;
	};
	return (specifier: string) => {
		const parts = specifier.split("/");
		const pkg = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
		if (
			!Object.hasOwn(dependencies, pkg) ||
			isBuiltin(specifier) ||
			parts.some((p) => !p || p === "." || p === ".." || p === "node_modules" || /[\\%?#:\0]/.test(p))
		)
			throw new Error(`Undeclared or unsupported dependency: ${specifier}`);
		const url = entry.resolve(specifier);
		if (!url.startsWith("file:") || !fileURLToPath(url).startsWith(join(root, "node_modules", pkg) + sep))
			throw new Error(`Import outside the dependency: ${specifier}`);
		return () => entry.load(url);
	};
}
