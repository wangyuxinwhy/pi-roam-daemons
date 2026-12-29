import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import { root } from "./plugin-root.ts";

it("reopening the same server store keeps code + JSON data but does not execute it", async () => {
	let t = await testServer({ plugins: [root] }, ctx);
	try {
		const me = await owner(t, ctx);
		const source = `export default function main(self,{state}){
    self.onLive(async ctx=>state.update(s=>({starts:Number(s.starts??0)+1}),ctx));
  }`;
		const params = await t.host.root(async (c) => {
			const things = await c.get(Things, {}),
				workspace = await things.pi({}, c);
			const { thing } = await makeThing(
				things,
				Daemon,
				{
					workspace,
					name: "retained",
					input: { source, config: { persist: "yes" } },
					by: { kind: "person", person: me.person },
				},
				c,
			);
			return { thing, workspace };
		}, ctx);
		const check = async (n: number) =>
			t.host.root(
				async (c) => {
					const v = withTicks(await c.get(Daemon.contract, params), "manage");
					assert.ok(v);
					assert.equal(v.definition.value.source, source);
					assert.equal(v.definition.value.config.persist, "yes");
					assert.equal(v.report.value.phase, "stopped");
					assert.equal(v.data.value.starts ?? 0, n);
					await v.start({ revision: 1 }, c);
					await until(v.data, (s) => s.starts === n + 1, within("state", c));
				},
				ctx,
				{ principal: me },
			);
		await check(0);
		t = await t.restart(ctx);
		await check(1);
	} finally {
		await t.close(ctx);
	}
});
