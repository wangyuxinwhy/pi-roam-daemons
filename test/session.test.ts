import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import type { DaemonId } from "../contract.ts";
import type { SendOptions } from "../scope.ts";
import { createStd } from "../std/index.ts";
import { root } from "./plugin-root.ts";

// The first model call runs this daemon inside a tool round, before the steering boundary.
const source = `export default function main(self, {std, state}) {
 self.onLive(async ctx=>{
  for (const mode of ["ridealong", "steer", "followUp"]) {
   await std.session.send({conversation:"1",text:"busy-"+mode,mode},ctx);
  }
  await state.update(()=>({sent:true}),ctx);
 });
}`;
const code = `const {daemon}=await tools.local__daemons__daemon__make({name:"Busy",source:${JSON.stringify(source)}});
await tools.local__daemons__daemon__start({daemon,revision:1});
for (let i=0;i<200;i++) {
 const {data}=await tools.local__daemons__daemon__status({daemon});
 if(data.sent) return "delivered";
}
throw new Error("Messages not delivered");`;

it("scripted model: idle and in-tool steering, passive context and follow-ups reach their own boundaries", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const user = await owner(t, ctx);
		const pi = await t.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
		const provider = await testModelProvider(
			t,
			{
				workspace: pi,
				by: user,
				script: [callAnswer("codemode", { code }), "first-answer", "second-answer", "third-answer"],
			},
			ctx,
		);
		const { workspace } = await t.host.root(
			async (c) =>
				makeWorkspace(
					await c.get(Things, {}),
					SessionWorkspace,
					{
						workspace: pi,
						name: "Test",
						input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
						by: { kind: "person", person: user.person },
					},
					c,
				),
			ctx,
		);
		const thing = "11111111-1111-4111-8111-111111111111" as DaemonId;
		const session = sessionOf(workspace),
			conversation = "1" as ConversationKey;
		const { send } = createStd({ thing, workspace, assertActive: () => {} }).session;
		const entries = () =>
			t.host.root(
				async (c) => {
					const r = withTicks(await c.get(AgentConversation, { session, conversation }), "read");
					assert.ok(r);
					return (await r.entries({ order: "ascending", limit: 50 }, c)).items;
				},
				ctx,
				{ principal: user },
			);
		await t.host.root(async (c) => {
			const passive = { conversation, text: "idle-ridealong", mode: "ridealong", requestId: "once" } as const;
			await send(passive, c);
			await send(passive, c);
			const other = createStd({
				thing: "22222222-2222-4222-8222-222222222222" as DaemonId,
				workspace,
				assertActive: () => {},
			});
			await other.session.send({ ...passive, text: "other-daemon" }, c);
			const control = await c.get(SessionControl, { session });
			const answer = () => control.answer({ conversation, entries: 50 }, c);
			assert.deepEqual(await answer(), { state: "idle", answers: [] });
			assert.match(JSON.stringify(await entries()), /idle-ridealong/);
			await assert.rejects(
				send({ conversation: "987654321", text: "no fallback", mode: "steer" }, c),
				/no conversation/i,
			);
			await send({ conversation, text: "idle-steer", mode: "steer" }, c);
			const idle = async () => {
				for (let i = 0; i < 200; i++) {
					const result = await answer();
					if (result.state === "idle") return result.answers.map((a) => a.text);
					await wait(50);
				}
				assert.fail("conversation did not settle");
			};
			const replies = await idle();
			assert.deepEqual(replies, ["first-answer", "second-answer"]);
			await send({ conversation, text: "idle-default" }, c);
			assert.deepEqual(await idle(), ["first-answer", "second-answer", "third-answer"]);
			const order = [
				"idle-ridealong",
				"other-daemon",
				"idle-steer",
				"busy-ridealong",
				"busy-steer",
				"first-answer",
				"busy-followUp",
				"second-answer",
				"idle-default",
				"third-answer",
			];
			const actual = (await entries()).flatMap((entry) =>
				order.filter((tag) => JSON.stringify(entry).includes(`"${tag}"`)),
			);
			assert.deepEqual(actual, order);
		}, ctx);
	} finally {
		await t.close(ctx);
	}
});

it("untyped sources cannot omit the target, misspell a mode, or send from outside a session", async () => {
	const t = await testServer({ plugins: [root] }, ctx);
	try {
		await t.host.root(async (c) => {
			const workspace = await (await c.get(Things, {})).pi({}, c);
			const std = createStd({ thing: "daemon" as DaemonId, workspace, assertActive: () => {} });
			assert.ok(Object.isFrozen(std) && Object.isFrozen(std.session));
			for (const conversation of [undefined, null, 123, "0", "01", "main", "9007199254740993"]) {
				await assert.rejects(
					std.session.send({ conversation, text: "bad" } as SendOptions, c),
					/explicit conversation/,
				);
			}
			const input = { conversation: "1", text: "hi" };
			await assert.rejects(
				std.session.send({ ...input, mode: "rideAlong" } as unknown as SendOptions, c),
				/Invalid delivery mode/,
			);
			await assert.rejects(std.session.send({ ...input, requestId: "" }, c), /requestId/);
			await assert.rejects(std.session.send({ ...input, text: "" }, c), /message text/);
			await assert.rejects(std.session.send(input, c), /belong to a session/);
		}, ctx);
	} finally {
		await t.close(ctx);
	}
});
