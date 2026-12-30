import { type PluginName, sessionOf, ThingPlace } from "@earendil-works/pi-roam/v1";
import { type DocumentId, DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { Factory } from "pi-roam-daemons/scope";

// 配置 {"document":"..."}。目标和投递策略属于这份源码，不是 Daemon 的内置能力。
const main: Factory = (self, { workspace, thing, config, state, log }) => {
	if (typeof config.document !== "string" || !config.document)
		throw new Error("Missing document ID in config.document");
	const target = config.document as DocumentId;
	const kind = self.get(WorkspaceKindOf, { workspace });
	const here = self.get(ThingPlace, { thing });
	const there = self.get(ThingPlace, { thing: target });
	const doc = self.get(DocumentKind.contract, { workspace, thing: target });
	const local = () =>
		kind.kind.value === SessionWorkspace.name &&
		here.workspace.value === workspace &&
		there.workspace.value === workspace;
	let armed = false;
	self.on(doc.text!, async (_change, ctx) => {
		if (!local()) {
			log("The daemon and document must share a session");
			return;
		}
		// self.on 会先推送当前快照，Restarting不算编辑。
		if (!armed) {
			await state.update((s) => ({ ...s, watching: target }), ctx);
			armed = true;
			log("Watching document", target);
			return;
		}
		const { markdown } = await doc.readText!({}, ctx);
		const n = Number(state.value.value.changes ?? 0) + 1;
		// 只在真正需要投递时握住 Worker 的 Remote，Routine 结束时由 ctx 回收。
		const control = await ctx.get(SessionControl, { session: sessionOf(workspace) });
		if (!local()) return;
		await control.send(
			{
				text: `Document changed: ${[...markdown].length} characters.`,
				author: { kind: "plugin", plugin: "local.daemons" as PluginName, name: "Document watcher" },
				requestId: `${thing}:${target}:${n}`,
				whenBusy: "followUp",
			},
			ctx,
		);
		await state.update((s) => ({ ...s, changes: n }), ctx);
		log("Notified session");
	});
};
export default main;
