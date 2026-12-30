import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type Reference, until, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import server from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = `import { sleep } from '@earendil-works/pi-roam/v1';
export default function main(self, { state, workspace, thing, log }) {
  const ms: number=25;
  self.onLive(async ctx=>{
    log('ready',workspace,thing);
    for(;;){
      await sleep(ms,ctx);
      await state.update(s=>{s.n=Number(s.n??0)+1;return s},ctx);
    }
  });
}`;
function edit(ref: Reference<typeof Daemon.contract>) {
	const result = withTicks(ref, "manage");
	assert.ok(result);
	return result;
}
let k: KindServer<typeof Daemon>;
beforeEach(async () => {
	k = await kindServer({ name: "local.daemons", root, server }, Daemon, ctx);
});
afterEach(async () => k.close());

it("two workspaces: one run for two starts, survives closing the page, stops independently", async () => {
	const a = await k.workspace(ids.session("a")),
		b = await k.workspace(ids.session("b"));
	const user = await owner(k, ctx);
	const A = await k.thingIn(a, "same", { source }),
		B = await k.thingIn(b, "same", { source });
	await k.holding(user, a, A, async (ref, c) => {
		const v = edit(ref);
		assert.equal(v.report.value.phase, "stopped");
		await Promise.all([v.start({ revision: 1 }, c), v.start({ revision: 1 }, c)]);
		await until(v.data, (d) => Number(d.n) > 0, within("tick", c));
		assert.equal(v.report.value.logs.filter((line) => line.text.startsWith("ready")).length, 1);
		assert.ok(v.report.value.logs.some((line) => line.text.includes(a) && line.text.includes(A)));
		await assert.rejects(v.edit({ revision: 1, source }, c), /Stop/);
	});
	await k.holding(user, b, B, async (r, c) => edit(r).start({ revision: 1 }, c));
	await wait(170);
	const last = await k.holding(user, a, A, async (r, c) => {
		const v = edit(r);
		assert.ok(Number(v.data.value.n) > 1);
		await v.stop(c);
		return v.data.value.n;
	});
	const midway = await k.holding(user, b, B, async (r) => Number(edit(r).data.value.n));
	await wait(125);
	await k.holding(user, b, B, async (r, c) => {
		assert.ok(Number(edit(r).data.value.n) > midway);
		await edit(r).stop(c);
	});
	await k.holding(user, a, A, async (r, c) => {
		const v = edit(r);
		assert.equal(v.data.value.n, last);
		await v.start({ revision: 1 }, c);
		await until(v.data, (d) => Number(d.n) > Number(last), within("resumed", c));
		await v.stop(c);
	});
});

it("save conflicts, invalid modules, factory errors & recovery", async () => {
	const me = await owner(k, ctx);
	const p = await k.thingIn(k.pi, "err", { source: "export default 123;" });
	await k.holding(me, k.pi, p, async (r, c) => {
		const v = edit(r);
		await assert.rejects(v.start({ revision: 1 }, c), /synchronous factory/);
		assert.equal(v.report.value.phase, "failed");
		await v.edit({ revision: 1, source: "export default function main( {" }, c);
		await assert.rejects(v.start({ revision: 1 }, c), /changed/);
		await assert.rejects(v.edit({ revision: 1, source }, c), /conflict/);
		await assert.rejects(v.start({ revision: 2 }, c));
		assert.equal(v.report.value.phase, "failed");
		await v.edit({ revision: 2, source: 'export default function main(){throw new Error("oops");}' }, c);
		await assert.rejects(v.start({ revision: 3 }, c), /oops/);
		await v.edit({ revision: 3, source }, c);
		await v.start({ revision: 4 }, c);
		await until(v.data, (s) => Number(s.n) > 0, within("fixed", c));
		await v.stop(c);
	});
});

it("moving the thing stops the old workspace execution; delete cancels the new one", async () => {
	const a = await k.workspace(ids.session("a")),
		b = await k.workspace(ids.session("b"));
	const user = await owner(k, ctx);
	const thing = await k.thingIn(a, "move", { source });
	await k.holding(user, a, thing, async (ref, c) => {
		const v = edit(ref);
		await v.start({ revision: 1 }, c);
		await until(v.data, (d) => Number(d.n) > 0, within("init", c));
	});
	await k.things.move({ thing, from: a, workspace: b }, ctx);
	await k.holding(user, b, thing, async (ref, c) => {
		const v = edit(ref);
		await until(v.report, (s) => s.phase === "stopped", within("stop on move", c));
		const last = v.data.value.n;
		await wait(80);
		assert.equal(v.data.value.n, last);
		await v.start({ revision: 1 }, c);
		await until(v.data, (s) => Number(s.n) > Number(last), within("next", c));
	});
	await k.things.remove({ workspace: b, thing }, ctx);
	await wait(80);
	assert.equal(k.world.errors.length, 0);
});

it("server authority is not granted by a shared Editor role", async () => {
	const editor = await k.person("Other");
	const thing = await k.thingIn(k.pi);
	await k.holding(editor, k.pi, thing, async (ref, c) => {
		const v = edit(ref);
		await assert.rejects(v.prepare({ revision: 1 }, c), /owner/i);
		await assert.rejects(v.start({ revision: 1 }, c), /owner/i);
		assert.equal(v.report.value.phase, "stopped");
	});
});

it("two remote principals see the same run and data; archive cancels it", async () => {
	const ws = await k.workspace(ids.session("shared"));
	const me = await owner(k, ctx),
		other = await k.person("Bob", ws);
	const thing = await k.thingIn(ws, "shared", { source });
	const h = await k.holders([me, other], ws, thing);
	try {
		const [a, b] = h.held;
		assert.notEqual(a.ref, b.ref);
		await edit(a.ref).start({ revision: 1 }, a.ctx);
		await until(edit(b.ref).data, (d) => Number(d.n) > 1, within("other observer", b.ctx));
		assert.equal(edit(b.ref).report.value.logs.filter((x) => x.text.startsWith("ready")).length, 1);
	} finally {
		await h.release();
	}
	await k.things.setArchived({ parent: k.pi, workspace: ws, archived: true }, ctx);
	await wait(60);
	await k.things.setArchived({ parent: k.pi, workspace: ws, archived: false }, ctx);
	await k.holding(me, ws, thing, async (r) => {
		const v = edit(r);
		assert.equal(v.report.value.phase, "stopped");
		const n = v.data.value.n;
		await wait(90);
		assert.equal(v.data.value.n, n);
	});
});

it("reload stops old local and allows one clean start with the retained state", async () => {
	const me = await owner(k, ctx),
		thing = await k.thingIn(k.pi, "reload", { source });
	await k.holding(me, k.pi, thing, async (r, c) => {
		const v = edit(r);
		await v.start({ revision: 1 }, c);
		await until(v.data, (d) => Number(d.n) > 0, within("tick", c));
	});
	await k.reload();
	await k.holding(me, k.pi, thing, async (r, c) => {
		const v = edit(r);
		assert.equal(v.report.value.phase, "stopped");
		const n = v.data.value.n;
		await wait(90);
		assert.equal(v.data.value.n, n);
		await v.start({ revision: 1 }, c);
		await until(v.data, (d) => Number(d.n) > Number(n), within("next", c));
		await v.stop(c);
	});
});

it("an inherited view does not take ownership or restart its ancestor", async () => {
	const ws = await k.workspace(ids.session("inherit"));
	const user = await owner(k, ctx);
	const thing = await k.thingIn(k.pi, "ancestor", { source });
	await k.holding(user, k.pi, thing, async (r, c) => edit(r).start({ revision: 1 }, c));
	await k.holding(user, ws, thing, async (r, c) => {
		const v = withTicks(r, "read");
		assert.ok(v);
		assert.equal(v.report.value.phase, "running");
		const controls = withTicks(r, "manage");
		if (controls) await assert.rejects(controls.restart({ revision: 1 }, c), /home workspace/);
	});
	await k.holding(user, k.pi, thing, async (r, c) => {
		const v = edit(r);
		assert.equal(v.report.value.phase, "running");
		await v.stop(c);
	});
});

it("config is immutable per generation; applying a new revision never forks the daemon", async () => {
	const me = await owner(k, ctx);
	const source = `import {sleep} from '@earendil-works/pi-roam/v1';
 export default function main(self,{state,config}){
  if(!Object.isFrozen(config)||!Object.isFrozen(config.nested))throw new Error('mutable config');
  self.onLive(async ctx=>{
    for(;;){
      await state.update(s=>({label:config.nested.label,n:Number(s.n??0)+1}),ctx);
      await sleep(20,ctx);
    }
  });
 }`;
	const thing = await k.thingIn(k.pi, "snapshot", { source, config: { nested: { label: "first" } } });
	await k.holding(me, k.pi, thing, async (r, c) => {
		const v = edit(r);
		await v.start({ revision: 1 }, c);
		await until(v.data, (d) => d.label === "first", within("first snapshot", c));
		await v.configure({ revision: 1, config: { nested: { label: "second" } } }, c);
		assert.equal(v.definition.value.revision, 2);
		assert.equal(v.report.value.activeRevision, 1);
		await assert.rejects(v.configure({ revision: 1, config: {} }, c), /conflict/);
		await assert.rejects(v.restart({ revision: 1 }, c), /changed/);
		await assert.rejects(v.start({ revision: 2 }, c), /restart/i);
		const first = Number(v.data.value.n);
		await until(v.data, (d) => Number(d.n) > first, within("no hot change", c));
		assert.equal(v.data.value.label, "first");
		await v.restart({ revision: 2 }, c);
		await until(v.data, (d) => d.label === "second", within("fresh config", c));
		assert.equal(v.report.value.activeRevision, 2);
		assert.ok(Number(v.data.value.n) > first);
		await v.stop(c);
		assert.equal(v.report.value.activeRevision, null);
	});
});

it("a daemon can finish its own generation without losing its identity or state", async () => {
	const me = await owner(k, ctx);
	const source = `export default function main(self,daemon){
   self.onLive(async ctx=>{
     await daemon.state.update(s=>({runs:Number(s.runs??0)+1, id:daemon.thing}),ctx);
     daemon.stop();
   });
 }`;
	const thing = await k.thingIn(k.pi, "self stop", { source });
	await k.holding(me, k.pi, thing, async (r, c) => {
		const v = edit(r);
		for (const n of [1, 2]) {
			await v.start({ revision: 1 }, c);
			await until(v.report, (d) => d.phase === "stopped", within("self stop", c));
			assert.equal(v.data.value.runs, n);
			assert.equal(v.data.value.id, thing);
		}
	});
});
