import { type Caller, callerKeyOf, contribute, defineFacet, forbidden, ThingPlace } from "@earendil-works/pi-roam/v1";
import { OwnerAccess, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { agentsHoldWork } from "@earendil-works/pi-roam/v1/server/control";
import { Daemon, type DaemonId, Data, Definition } from "./contract.ts";
import { daemonsPlugin as p } from "./plugin.ts";
import { Run, Slot } from "./runtime.ts";
import { heartbeat } from "./sample.ts";
import type { Context } from "./scope.ts";

const Definitions = p.thingValue(Daemon, "definition", {
	version: 1,
	schema: Definition,
	empty: { revision: 1, source: heartbeat, config: {} },
});
function checked(config: Data) {
	if (Buffer.byteLength(JSON.stringify(config)) > 65536) throw new Error("Config exceeds 64 KiB");
	return config;
}
const State = p.thingValue(Daemon, "state", { version: 1, schema: Data, empty: {} });

// 与安装原生插件相同的信任级别。不实现一套新权限系统；不因某人仅有工作空间编辑权就授予服务器代码执行权。
async function trusted(caller: Caller, ctx: Context) {
	if (caller.kind === "person" && (await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value) return;
	if (caller.kind === "agent" && (await agentsHoldWork(caller.session, ctx))) return;
	throw forbidden("Starting a daemon requires the Pi owner or an agent with Work on This device");
}

export default defineFacet((host) => {
	const slots = new Map<DaemonId, Slot>();
	contribute(host, p.id("manager"), (self) => {
		self.open(
			async () => slots,
			(all) => {
				for (const slot of all.values()) slot.stop("Plugin unloaded");
				all.clear();
			},
		);
	});
	host.serve(Run, ({ thing, generation }, self) => {
		const slot = slots.get(thing);
		if (!slot?.active || slot.active.generation !== generation) return {};
		slot.activate(generation, self, State.at(self, thing));
		return {};
	});
	thingServer(host, Daemon, {
		values: [Definitions, State],
		making: async ({ thing, input }, ctx) => {
			await Definitions.start(
				thing,
				{
					source: input.source ?? heartbeat,
					config: checked(input.config ?? (input.source === undefined ? { intervalMs: 5000 } : {})),
					revision: 1,
				},
				ctx,
			);
		},
		deleted: async (thing) => {
			const slot = slots.get(thing);
			if (slot)
				await slot.serial(async () => {
					slot.stop("Deleted");
					slots.delete(thing);
				});
		},
		implement: ({ thing, workspace, caller, self }) => {
			const runtime = self.registry(ServerRuntime);
			const definition = Definitions.at(self, thing),
				data = State.at(self, thing);
			const slot = slots.get(thing) ?? new Slot(thing);
			slots.set(thing, slot);
			const status = self.writable(slot.report);
			self.open(
				async () => slot.follow((r) => status.set(r)),
				(unsubscribe) => unsubscribe(),
			);
			const report = self.derive([status], ([value]) => value);
			// 被后代 Workspace 继承时可以查看，但不能从继承路径操作上层程序。
			const atHome = async (ctx: Context) => {
				const place = await ctx.get(ThingPlace, { thing });
				if (place.workspace.value !== workspace) throw forbidden("Manage this daemon in its home workspace");
			};
			// 配置可以预先保存；正在运行的那一代仍然读取启动时的快照。
			const change = (revision: number, patch: { source: string } | { config: Data }, ctx: Context) =>
				slot.serial(async () => {
					await atHome(ctx);
					if ("source" in patch && slot.active) throw new Error("Stop the daemon before editing its source");
					if ("config" in patch) checked(patch.config);
					await definition.update((old) => {
						if (old.revision !== revision) throw new Error("Revision conflict. Read the definition again");
						return { ...old, ...patch, revision: old.revision + 1 };
					}, ctx);
					slot.saved(revision + 1);
					return null;
				});
			const launch =
				(restart: boolean) =>
				({ revision }: { revision: number }, ctx: Context) =>
					slot.serial(async () => {
						await trusted(caller, ctx);
						await atHome(ctx);
						const saved = definition.value.value;
						if (saved.revision !== revision)
							throw new Error("Revision changed. Review the definition before starting");
						if (restart && slot.active) slot.stop("Restarting");
						await slot.start(runtime.value.host, saved, workspace, ctx);
						return null;
					});
			return {
				definition: () => definition.value,
				data: () => data.value,
				report: () => report,
				edit: ({ source, revision }, ctx) => change(revision, { source }, ctx),
				configure: ({ config, revision }, ctx) => change(revision, { config }, ctx),
				start: launch(false),
				restart: launch(true),
				stop: async (ctx) =>
					slot.serial(async () => {
						await atHome(ctx);
						if (slot.active) slot.stop();
						return null;
					}),
			};
		},
	});
});
