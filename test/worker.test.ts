import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { root } from "./plugin-root.ts";

it("agent makes, reads, saves, launches and stops a Daemon from Code Mode", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const h = await testHarness(t, { plugins: [root] }, ctx);
		try {
			const code = `const {daemon}=await tools.local__daemons__daemon__make({name:'Test',config:{label:'initial'}});
       const changed = await tools.local__daemons__daemon__dependencies({daemon,revision:1,dependencies:{croner:"9.0.0"}});
       const pending = await tools.local__daemons__daemon__status({daemon});
       if(pending.dependencies.status!=="unprepared") throw Error("Expected unprepared");
       const cleared = await tools.local__daemons__daemon__dependencies({daemon,revision:changed.revision,dependencies:{}});
       const prepared = await tools.local__daemons__daemon__prepare({daemon,revision:cleared.revision});
       if(prepared.total || prepared.revision!==cleared.revision) throw Error("Unexpected preparation");
       const before=await tools.local__daemons__daemon__read({daemon});
       const saved = await tools.local__daemons__daemon__check({daemon, revision:before.revision});
       if(!saved.ok)throw Error(JSON.stringify(saved.diagnostics));
       const draft = await tools.local__daemons__daemon__check({daemon,revision:before.revision,source:'export default async function main() {}'});
       if(draft.ok || draft.diagnostics[0].code!=="DAEMON002") throw Error(JSON.stringify(draft));
       const {revision}=await tools.local__daemons__daemon__edit({daemon,revision:before.revision,source:'export default function main(self, {config,log}) { self.onLive(async () => {log(config.label)}) }'});
       await tools.local__daemons__daemon__start({daemon,revision});
       const next=await tools.local__daemons__daemon__configure({daemon,revision,config:{label:'worker demo'}});
       await tools.local__daemons__daemon__restart({daemon,revision:next.revision});
       const {logs}=await tools.local__daemons__daemon__logs({daemon});
       const snap=await tools.local__daemons__daemon__status({daemon});
       await tools.local__daemons__daemon__stop({daemon});
       return [snap.revision,snap.report.phase,logs.map(l=>l.text).join(';'),(await tools.local__daemons__daemon__status({daemon})).report.phase];`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")]),
			]);
			assert.equal((await h.ask("Run the approved demo.", ctx)).status, "done");
			assert.match(h.results()[0]!.text, /5[\s\S]*running[\s\S]*initial[\s\S]*worker demo[\s\S]*stopped/);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await t.close(ctx);
	}
});

it("an agent can discover the typed factory and check through make/edit and read std by heading", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const h = await testHarness(t, { plugins: [root, builtInPlugin("docs")] }, ctx);
		try {
			const code = `
        for (const name of ["make", "edit"]) {
          const help = await api("local__daemons__daemon__" + name);
          for (const hint of ["import type { Factory }", "pi-roam-daemons/scope", "const main: Factory", "export default main", "check({daemon, revision, source})"]) {
            if (!help.includes(hint)) throw Error(name + ": missing " + hint);
          }
          if (!help.includes("local.daemons:programming") || !help.includes("local.daemons:std")) throw Error(name);
        }
        const read = args => tools.pi__docs__tools__read(args);
        const guide = await read({doc: "local.daemons:programming"});
        const check = await read({doc:"local.daemons:check"});
        if (!guide.text.includes("local.daemons:check") || !check.text.includes("pi-roam-daemons/scope")) throw Error("check");
        const index = await read({doc: "local.daemons:std"});
        const deps = await read({doc:"local.daemons:dependencies"});
        if(!deps.text.includes("prepare") || !deps.text.includes("package-lock.json")) throw Error("dependencies");
        if (!guide.text.includes("scope") || !index.text.includes("local.daemons:std-session")) throw Error("index");
        return (await read({doc: "local.daemons:std-session", section: "send"})).text;`;
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await h.ask("Find the daemon standard library.", ctx);
			assert.match(h.results()[0]!.text, /std.session.send[\s\S]*ridealong/);
			assert.match(h.sections().get("codemode") ?? "", /built-in std/);
			assert.match(h.sections().get("codemode") ?? "", /Factory from pi-roam-daemons\/scope/);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await t.close(ctx);
	}
});
