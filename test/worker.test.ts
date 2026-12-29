import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { root } from "./plugin-root.ts";

it("agent makes, reads, saves, launches and stops a Daemon from Code Mode", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const h = await testHarness(t, { plugins: [root] }, ctx);
		try {
			const code = `const {daemon}=await tools.local__daemons__daemon__make({name:'Test',config:{label:'initial'}});
       const before=await tools.local__daemons__daemon__read({daemon});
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
			assert.match(h.results()[0]!.text, /3[\s\S]*running[\s\S]*initial[\s\S]*worker demo[\s\S]*stopped/);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await t.close(ctx);
	}
});
