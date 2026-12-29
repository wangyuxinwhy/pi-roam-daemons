import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { TEST_MODEL_PROVIDER, testHarness, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, InboxDoc, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import type { DaemonId } from "../contract.ts";
import { PassiveDelivery } from "../delivery/contract.ts";
import { root } from "./plugin-root.ts";

it("ridealong: explicit target, native transcript, no wake, one copy in the next request, no follow-up or Stop revival", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const h = await testHarness(t, { plugins: [root] }, ctx);
		try {
			const { durable } = await h.harness(ctx);
			const main = await durable.root(ctx);
			const other = await durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
			const thing = "11111111-1111-4111-8111-111111111111" as DaemonId;
			const append = (text: string, conversation = String(main.id)) =>
				h.host.root(
					async (c) =>
						(await c.get(PassiveDelivery, { session: h.session })).append(
							{ thing, conversation: conversation as ConversationKey, text, requestId: text },
							c,
						),
					within("passive delivery", ctx),
					{ principal: { kind: "server" } },
				);
			// Even the session worker itself cannot inject a daemon-attributed entry.
			await assert.rejects(
				h.host.root(
					async (c) => {
						await c.get(PassiveDelivery, { session: h.session });
					},
					within("admission", ctx),
				),
				/Server only/,
			);
			const requests: string[] = [];
			const entered = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			const stopping = Promise.withResolvers<void>();
			h.respond([
				({ messages }) => {
					requests.push(JSON.stringify(messages));
					return fauxAssistantMessage("first");
				},
				async ({ messages }) => {
					requests.push(JSON.stringify(messages));
					entered.resolve();
					await finish.promise;
					return fauxAssistantMessage("second");
				},
				async ({ messages }, options) => {
					requests.push(JSON.stringify(messages));
					stopping.resolve();
					await new Promise<void>((resolve) =>
						options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
					);
					return fauxAssistantMessage("aborted");
				},
				({ messages }) => {
					requests.push(JSON.stringify(messages));
					return fauxAssistantMessage("unexpected");
				},
			]);
			await append("other-only", String(other.id));
			assert.match(JSON.stringify((await other.entries({}, 30, undefined, ctx)).items), /other-only/);
			await assert.rejects(append("no fallback", "987654321"), /Unknown conversation/);
			await append("idle-marker");
			await append("idle-marker");
			await main.waitForIdle(ctx);
			assert.equal(requests.length, 0);
			const entries = (await main.entries({}, 30, undefined, ctx)).items.filter((e) => inputAuthor(e));
			assert.equal(entries.length, 1);
			assert.deepEqual(inputAuthor(entries[0]), {
				kind: "plugin",
				plugin: "local.daemons",
				name: `Daemon ${thing}`,
			});
			assert.match(JSON.stringify(entries[0]?.model), /idle-marker/);
			assert.equal((await h.ask("Read the update.", ctx)).status, "done");
			assert.equal(requests.length, 1);
			assert.equal(requests[0]!.split("idle-marker").length, 2);
			assert.doesNotMatch(requests[0]!, /other-only|no fallback/);
			const busy = h.ask("Work.", ctx);
			await entered.promise;
			try {
				await append("busy-marker");
				assert.equal((await durable.snapshot(InboxDoc, main.id, ctx))?.items[0]?.mode, "write");
			} finally {
				finish.resolve();
			}
			await busy;
			await main.waitForIdle(ctx);
			assert.equal(requests.length, 2);
			assert.match(JSON.stringify(await main.context(ctx)), /busy-marker/);
			const pending = h.ask("Stop me.", ctx);
			await stopping.promise;
			await main.submit({ type: "input", content: "keep me", whenBusy: "followUp", onAbort: "keep" }, ctx);
			await main.abort(ctx);
			await pending;
			await main.waitForIdle(ctx);
			const retained = await durable.snapshot(InboxDoc, main.id, ctx);
			assert.equal(retained?.items[0]?.mode, "followUp");
			await assert.rejects(append("blocked-marker"), /retained inputs/);
			assert.deepEqual(await durable.snapshot(InboxDoc, main.id, ctx), retained);
			assert.equal((await durable.snapshot(LiveDoc, main.id, ctx))?.run, undefined);
			assert.doesNotMatch(JSON.stringify(await main.context(ctx)), /blocked-marker/);
			assert.equal(requests.length, 3);
			assert.equal(requests[2]!.split("busy-marker").length, 2);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await t.close(ctx);
	}
});
