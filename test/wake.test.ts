import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, sessionOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import { root } from "./plugin-root.ts";

for (const directed of [false, true])
	it(
		directed
			? "directed: membership and undo stay silent, same-length change wakes once after 3 s, stop cancels"
			: "native document → self.on → session worker + faux reply; other session stays asleep",
		async () => {
			const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
			try {
				const user = await owner(t, ctx);
				const pi = await t.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
				const provider = await testModelProvider(t, { workspace: pi, by: user, script: ["Received."] }, ctx);
				const { workspace, other, doc, daemon } = await t.host.root(async (c) => {
					const things = await c.get(Things, {}),
						by = { kind: "person" as const, person: user.person };
					const session = (name: string) =>
						makeWorkspace(
							things,
							SessionWorkspace,
							{
								workspace: pi,
								name,
								input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
								by,
							},
							c,
						);
					const { workspace } = await session("A"),
						other = (await session("B")).workspace;
					const doc = (
						await makeThing(
							things,
							DocumentKind,
							{ workspace, name: "doc", input: { markdown: "before" }, by },
							c,
						)
					).thing;
					const source = await readFile(
						new URL(
							directed ? "../examples/document-watch-directed.ts" : "../examples/document-watch.ts",
							import.meta.url,
						),
						"utf8",
					);
					const daemon = (
						await makeThing(
							things,
							Daemon,
							{
								workspace,
								name: "watch",
								input: {
									source,
									config: directed
										? { document: doc, conversation: "1", debounceMs: 3000 }
										: { document: doc },
								},
								by,
							},
							c,
						)
					).thing;
					return { workspace, other, doc, daemon };
				}, ctx);
				await t.host.root(
					async (c) => {
						const p = withTicks(await c.get(Daemon.contract, { workspace, thing: daemon }), "manage");
						assert.ok(p);
						await p.start({ revision: 1 }, c);
						await until(p.data, (s) => s.watching === doc, within("watch attached", c));
						assert.equal((await t.workers(ctx))[sessionOf(workspace)], undefined);
						const d = await c.get(DocumentKind.contract, { workspace, thing: doc });
						if (directed) {
							// 新编辑器进入和退出会实际写入两行，但正文完全不变。
							const { client, snapshot } = await d.textOpen!({}, c);
							await d.textSelect!({ client, lineage: snapshot.lineage, selection: null }, c);
							await wait(3300);
							const logs = p.report.value.logs.map((line) => line.text).join(" ");
							assert.match(logs, /join/);
							assert.match(logs, /leave/);
							assert.match(logs, /Text unchanged/);
							assert.equal((await t.workers(ctx))[sessionOf(workspace)], undefined);
							await d.writeText!({ markdown: "before!" }, c);
							await d.writeText!({ markdown: "before" }, c);
							await wait(3200);
							assert.equal((await t.workers(ctx))[sessionOf(workspace)], undefined);
							for (let i = 0; i < 6; i++) {
								await d.writeText!({ markdown: `typing ${i}` }, c);
								await wait(150);
							}
						}
						await d.writeText!({ markdown: directed ? "bef🌿re" : "after" }, c);
						const last = performance.now();
						if (directed) {
							await wait(2600);
							assert.equal((await t.workers(ctx))[sessionOf(workspace)], undefined);
						}
						await until(p.data, (s) => s.changes === 1, within("wake", c));
						assert.ok((await t.workers(ctx))[sessionOf(workspace)]);
						assert.equal((await t.workers(ctx))[sessionOf(other)], undefined);
						if (directed) {
							assert.ok(performance.now() - last >= 2980);
							await wait(3200);
							assert.equal(p.data.value.changes, 1);
							assert.match(p.report.value.logs.at(-1)?.text ?? "", /length 6 → 6/);
							await d.writeText!({ markdown: "cancel this" }, c);
							await wait(200);
						}
						await p.stop(c);
						if (directed) {
							await wait(3100);
							assert.equal(p.data.value.changes, 1);
						}
					},
					ctx,
					{ principal: user },
				);
				await t.host.root(async (c) => {
					const control = await c.get(SessionControl, { session: sessionOf(workspace) });
					for (let i = 0; i < 80; i++) {
						const answers = (await control.answer({ entries: 50 }, c)).answers;
						const answer = answers[0];
						if (answer) {
							assert.equal(answers.length, 1);
							assert.equal(answer.text, "Received.");
							assert.deepEqual(answer.author, {
								kind: "plugin",
								plugin: "local.daemons",
								name: directed ? `Daemon ${daemon}` : "Document watcher",
							});
							return;
						}
						await wait(100);
					}
					assert.fail("worker did not answer");
				}, ctx);
			} finally {
				await t.close(ctx);
			}
		},
	);
