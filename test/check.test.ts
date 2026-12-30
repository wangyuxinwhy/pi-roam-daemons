import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import { root } from "./plugin-root.ts";

it("checks the saved heartbeat and unsaved candidates without changing the live generation", async () => {
	const t = await testServer({ plugins: [root] }, ctx);
	try {
		const me = await owner(t, ctx);
		const params = await t.host.root(async (c) => {
			const things = await c.get(Things, {}),
				workspace = await things.pi({}, c);
			const { thing } = await makeThing(
				things,
				Daemon,
				{
					workspace,
					name: "Types",
					input: { config: { intervalMs: 86400000 } },
					by: { kind: "person", person: me.person },
				},
				c,
			);
			return { thing, workspace };
		}, ctx);
		await t.host.root(
			async (c) => {
				const v = withTicks(await c.get(Daemon.contract, params), "manage")!;
				const saved = structuredClone(v.definition.value);
				const check = (source?: string) =>
					v.check(source === undefined ? { revision: 1 } : { revision: 1, source }, c);
				await assert.rejects(v.check({ revision: 2 }, c), /Revision/);
				assert.deepEqual(await check(), { revision: 1, ok: true, diagnostics: [] });
				await v.start({ revision: 1 }, c);
				const { started } = v.report.value;
				const source = `import type { Factory } from "pi-roam-daemons/scope";
import { exit } from "node:process";
exit(5);
const main: Factory = (self, { std }) => {
  self.onLive(async ctx => {
    await std.session.send({conversation: 7678, text:"Hello"}, ctx);
  });
};
export default main;`;
				const bad = await check(source);
				assert.equal(bad.ok, false);
				assert.deepEqual(
					bad.diagnostics.map((d) => [d.code, d.line, d.column, d.length]),
					[["TS2322", 6, 29, 12]],
				);
				assert.deepEqual((await check(source.replace("7678", '"7678"'))).diagnostics, []);
				const example = await readFile(new URL("../examples/document-watch-directed.ts", import.meta.url), "utf8");
				assert.deepEqual((await check(example)).diagnostics, []);
				const legacy = await check(source.replace("pi-roam-daemons/scope", "../scope.ts"));
				assert.deepEqual(
					legacy.diagnostics.map((d) => d.code),
					["TS2322"],
				);
				const invalid = await check(`import type {Factory} from "pi-roam-daemons/scope";
import "acorn";
const main: Factory = async () => {};
export default main;`);
				assert.ok(invalid.diagnostics.some((d) => d.code === "DAEMON002"));
				assert.ok(invalid.diagnostics.some((d) => d.code === "DAEMON004" && d.line === 2));
				assert.equal(
					(await check('/// <reference path="./other.ts" />\nexport default function main() {}')).diagnostics[0]
						?.code,
					"DAEMON006",
				);
				const syntax = await check("export default function main( {");
				assert.match(syntax.diagnostics[0]!.code, /^TS/);
				const top = await check("await Promise.resolve(); export default function main() {}");
				assert.ok(top.diagnostics.some((d) => d.code === "DAEMON003" && d.column === 1));
				assert.deepEqual(v.definition.value, saved);
				assert.equal(v.report.value.started, started);
				assert.equal(v.report.value.phase, "running");
				await v.stop(c);
			},
			ctx,
			{ principal: me },
		);
	} finally {
		await t.close(ctx);
	}
});
