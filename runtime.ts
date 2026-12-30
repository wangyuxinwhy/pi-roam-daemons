import { randomUUID } from "node:crypto";
import { formatWithOptions } from "node:util";
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Ctx,
	type Host,
	type PiRoamPrincipal,
	type Reference,
	type Self,
	str,
	ThingPlace,
	type ThingValueAt,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { DaemonId, type Data, type Definition, type Report } from "./contract.ts";
import { openEnvironment } from "./dependencies/environment.ts";
import { compile, type Instantiate } from "./loader.ts";
import { daemonsPlugin as p } from "./plugin.ts";
import type { DaemonScope, Factory } from "./scope.ts";
import { createStd } from "./std/index.ts";

type Context = Ctx<PiRoamPrincipal>;
// ThingId 决定排他性；generation 只隔开快速重启时仍在收尾的旧 Attempt。
export const Run = p.local("run", { version: 1, params: { thing: DaemonId, generation: str() }, members: {} });
const initial = (): Report => ({
	phase: "stopped",
	activeRevision: null,
	started: 0,
	error: "",
	logs: [],
	preparing: false,
	dependencyError: "",
});
const reason = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 1200);

// 隔离持久定义与正在运行的代码，嵌套对象、数组同样冻结。
function freeze<T>(value: T): T {
	if (value && typeof value === "object") {
		for (const child of Object.values(value)) freeze(child);
		Object.freeze(value);
	}
	return value;
}

type Active = {
	generation: string;
	workspace: WorkspaceId;
	main: Factory;
	config: DaemonScope["config"];
	controller: AbortController;
	place: Reference<typeof ThingPlace>;
	ref?: Reference<typeof Run>;
};

// 一个 Thing 一个 Slot，而非每个访问者一个。日志是短期运行信息，不写入数据库。
export class Slot {
	report = initial();
	active?: Active;
	private listeners = new Set<(r: Report) => void>();
	private tail: Promise<unknown> = Promise.resolve();
	readonly thing: DaemonId;
	constructor(thing: DaemonId) {
		this.thing = thing;
	}
	// 同一实例的保存、启动、停止串行；不同 Thing 之间没有共享队列。
	serial<T>(fn: () => Promise<T>): Promise<T> {
		const job = this.tail.then(fn, fn);
		this.tail = job.catch(() => {});
		return job;
	}
	follow(receive: (r: Report) => void) {
		this.listeners.add(receive);
		receive(this.report);
		return () => {
			this.listeners.delete(receive);
		};
	}
	private publish(patch: Partial<Report>) {
		this.report = { ...this.report, ...patch };
		for (const receive of this.listeners) receive(this.report);
	}
	private log(text: string) {
		this.publish({ logs: [...this.report.logs.slice(-59), { at: Date.now(), text: text.slice(0, 800) }] });
	}
	private preparation?: AbortController;
	cancelPreparation() {
		this.preparation?.abort();
	}
	// Do not hold the management queue across npm I/O: a running generation can still stop.
	async prepare<T>(ctx: Context, run: (signal: AbortSignal) => Promise<T>) {
		if (this.preparation) throw new Error("Dependencies already preparing");
		const controller = new AbortController();
		this.preparation = controller;
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(180000),
			...(ctx.abortSignal ? [ctx.abortSignal] : []),
		]);
		this.publish({ preparing: true, dependencyError: "" });
		try {
			return await run(signal);
		} catch (e) {
			if (!controller.signal.aborted) this.publish({ dependencyError: reason(e) });
			throw e;
		} finally {
			this.preparation = undefined;
			this.publish({ preparing: false });
		}
	}
	saved(revision: number) {
		this.publish({ dependencyError: "" });
		if (!this.active) this.publish({ phase: "stopped", error: "", started: 0 });
		this.log(`Saved v${revision}${this.active ? " (pending restart)" : ""}`);
	}
	stop(message = "Stopped", error = "") {
		const run = this.active;
		this.active = undefined;
		if (run) {
			run.controller.abort();
			run.ref?.release(); // Chord 负责结束这个 Local 的 Routine / 依赖。
			run.place.release();
		}
		this.publish({ phase: error ? "failed" : "stopped", activeRevision: null, error });
		this.log(message);
	}
	async start(
		host: Host<PiRoamPrincipal>,
		definition: Definition,
		workspace: WorkspaceId,
		ctx: Context,
		cacheDir: string,
		restart: boolean,
	) {
		const { source, revision } = definition;
		if (this.active && !restart) {
			if (this.report.activeRevision !== revision)
				throw new Error("Restart to apply the saved configuration or dependencies");
			return;
		}

		const controller = new AbortController();
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(10000),
			...(ctx.abortSignal ? [ctx.abortSignal] : []),
		]);
		const opening = withAbortSignal(signal, ctx);
		// Validate the snapshot and all import paths before disturbing the active generation.
		let load: Instantiate;
		try {
			const program = compile(source, `daemon-${this.thing}.ts`);
			const env = await openEnvironment(cacheDir, definition, signal).catch((error) => {
				if (!signal.aborted) this.publish({ dependencyError: reason(error) });
				throw error;
			});
			load = program.link(env);
			signal.throwIfAborted();
		} catch (e) {
			if (!this.active) this.stop(`Start failed: ${reason(e)}`, reason(e));
			throw e;
		}
		if (this.active) this.stop("Restarting");
		this.publish({ phase: "starting", activeRevision: revision, started: Date.now(), error: "" });
		try {
			const generation = randomUUID();
			const log = (...args: unknown[]) => {
				if (!controller.signal.aborted)
					this.log(formatWithOptions({ depth: 4, maxArrayLength: 20, maxStringLength: 700 }, ...args));
			};
			const config = freeze(structuredClone(definition.config));
			const place = await host.get(ThingPlace, { thing: this.thing }, opening);
			if (place.workspace.value !== workspace) {
				place.release();
				throw new Error("Start this daemon in its home workspace");
			}
			let main: Factory;
			try {
				main = await awaitWithContext(load(log, signal), opening);
				signal.throwIfAborted();
				if (place.state.value.kind !== "live" || place.workspace.value !== workspace)
					throw new Error("Daemon moved during start");
			} catch (e) {
				place.release();
				throw e;
			}
			const run: Active = { generation, place, workspace, main, controller, config };
			this.active = run;
			// 归属变化或被归档后结束旧实例。
			const departed = () => {
				if (this.active === run) this.stop("Daemon moved or unavailable");
			};
			const watching = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
			void until(place.workspace, (w) => w !== workspace, watching).then(departed, departed);
			void until(place.state, (s) => s.kind !== "live", watching).then(departed, departed);
			// 长期持有权属于服务端，不属于调用 start 的用户或某个页面。
			const ref = await host.get(Run, { thing: this.thing, generation }, opening);
			if (this.active !== run) {
				ref.release();
				throw new Error("Start canceled");
			}
			run.ref = ref;
			this.publish({ phase: "running" });
			this.log(`Started v${revision}`);
			const lost = () => {
				if (this.active === run) this.stop("Run ended", "Run ended. Check dependencies and restart");
			};
			void until(ref.state, (s) => s.kind !== "live", watching).then(lost, lost);
		} catch (e) {
			controller.abort();
			this.stop(`Start failed: ${reason(e)}`, reason(e) || "Start failed");
			throw e;
		}
	}

	// 唯一调用用户 Factory 的地方。传递原生 self；只附加该 Thing 自身的能力。
	activate(generation: string, self: Self<PiRoamPrincipal>, data: ThingValueAt<Data>) {
		const run = this.active;
		if (!run || generation !== run.generation) throw new Error("Stale run");
		const { workspace } = run;

		const check = () => {
			if (this.active !== run || run.place.state.value.kind !== "live" || run.place.workspace.value !== workspace)
				throw new Error("Daemon stopped");
		};
		const scope: DaemonScope = {
			std: createStd({ thing: this.thing, workspace, assertActive: check }),
			config: run.config,
			thing: this.thing,
			workspace,
			log: (...args) => {
				if (this.active === run)
					this.log(formatWithOptions({ depth: 4, maxArrayLength: 20, maxStringLength: 700 }, ...args));
			},
			state: {
				value: data.value,
				update: (fn, ctx) =>
					data.update((current) => {
						check();
						const next = fn(current);
						if (!next || typeof next !== "object" || Array.isArray(next) || typeof next.then === "function")
							throw new Error("State must be a JSON object");
						if (Buffer.byteLength(JSON.stringify(next)) > 65536) throw new Error("State exceeds 64 KiB");
						return next;
					}, ctx),
			},
			stop: () => {
				// onLive 可能在 host.get 返回前同步请求停止，排在启动操作之后处理。
				void this.serial(async () => {
					if (this.active === run) this.stop("Stopped by daemon");
				});
			},
		};
		const result: unknown = run.main(self, Object.freeze(scope));
		if (result !== undefined) {
			if (result instanceof Promise) void result.catch(() => {});
			throw new Error("The factory must be synchronous and return nothing");
		}
	}
}
