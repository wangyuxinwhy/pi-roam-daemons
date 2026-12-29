import {
	allow,
	constant,
	deny,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { daemonAuthor, PassiveDelivery } from "./contract.ts";

export function servePassiveDelivery(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		PassiveDelivery,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			return {
				append: async ({ conversation, text, thing, requestId }, ctx) => {
					const open = (await until(harness, (value) => value !== undefined, ctx))!;
					if (open.closing) throw invalid("args", "Session closed");
					await open.ready(ctx);
					const target = await open.durable.conversation(conversationId(conversation), ctx);
					if (!target) throw invalid("args", `Unknown conversation ${conversation}`);
					// Use the native transcript entry and sender block, but never submit it as an input.
					const { entry, content } = inputDraft(daemonAuthor(thing), text, []);
					await target.commit(async (tx) => {
						if (open.closing) throw invalid("args", "Session closed");
						const live = await tx.doc(LiveDoc, target.id);
						// An idle write flushes retained inputs and starts a run. Stop cannot interleave
						// this check and admission: both happen inside the same Durable commit.
						if (!live.run && (await tx.doc(InboxDoc, target.id)).items.some((item) => item.mode !== "write"))
							throw invalid("args", "Passive delivery blocked by retained inputs");
						await target.admit(tx, {
							type: "write",
							requestId: `local.daemons:ridealong:${requestId}`,
							entry: { ...entry, model: [{ role: "user", content, timestamp: Date.now() }] },
						});
					}, ctx);
					return null;
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("Server only")) },
	);
}
