import { randomUUID } from "node:crypto";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { SAID_MAX, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { daemonAuthor, PassiveDelivery } from "../delivery/contract.ts";
import type { Context } from "../scope.ts";
import type { StdEnvironment } from "./index.ts";

export type DeliveryMode = "steer" | "followUp" | "ridealong";
export interface SendOptions {
	conversation: string;
	text: string;
	mode?: DeliveryMode;
	requestId?: string;
}

export function createSessionModule({ workspace, thing, assertActive }: StdEnvironment) {
	async function send(
		{ conversation, text, mode = "followUp", requestId = randomUUID() }: SendOptions,
		ctx: Context,
	): Promise<void> {
		assertActive();
		// Source is stripped, not type-checked. Never pass undefined to a main-by-default API.
		if (
			typeof conversation !== "string" ||
			!/^[1-9]\d*$/.test(conversation) ||
			!Number.isSafeInteger(Number(conversation))
		)
			throw new Error("Expected an explicit conversation key");
		if (mode !== "steer" && mode !== "followUp" && mode !== "ridealong") throw new Error("Invalid delivery mode");
		if (typeof text !== "string" || !text.length || text.length > SAID_MAX) throw new Error("Invalid message text");
		if (typeof requestId !== "string" || !requestId.length || requestId.length + thing.length + 1 > 200)
			throw new Error("Invalid delivery requestId");

		// Resolve on demand: daemons that never send need no additional Chord dependencies.
		const kind = await ctx.get(WorkspaceKindOf, { workspace });
		if (kind.kind.value !== SessionWorkspace.name) throw new Error("Daemon must belong to a session");
		assertActive();
		const target = { session: sessionOf(workspace) };
		const input = { conversation: conversation as ConversationKey, text, requestId: `${thing}:${requestId}` };
		if (mode === "ridealong") {
			const passive = await ctx.get(PassiveDelivery, target);
			assertActive();
			await passive.append({ ...input, thing }, ctx);
		} else {
			const control = await ctx.get(SessionControl, target);
			assertActive();
			await control.send({ ...input, author: daemonAuthor(thing), whenBusy: mode }, ctx);
		}
	}
	return Object.freeze({ send });
}
