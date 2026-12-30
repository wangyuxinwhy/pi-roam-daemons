import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE, targetPath } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import { root } from "./plugin-root.ts";

it("editor saves, starts, survives reopening, stops on a phone", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage({ plugins: [root], as: owner, viewport: DESKTOP }, ctx);
	const b = page.browser;
	const see = async (expr: string) => {
		for (let i = 0; i < 120; i++) {
			if (await b.evaluate(`Boolean(${expr})`)) return;
			await wait(90);
		}
		assert.fail(
			`${expr}\n${await b.evaluate("document.body.innerText.slice(-800)")} ${JSON.stringify(b.errors).slice(-500)}`,
		);
	};
	try {
		const target = await page.server.host.root(async (c) => {
			const t = await c.get(Things, {}),
				workspace = await t.pi({}, c);
			const { thing } = await makeThing(
				t,
				Daemon,
				{ workspace, name: "Heartbeat", input: {}, by: { kind: "person", person: page.as.person } },
				c,
			);
			return { workspace, thing };
		}, ctx);
		await page.open(targetPath([target.workspace], { kind: "thing", ...target }));
		const shot = async (name: string) => {
			if (process.env.DAEMON_SHOTS) {
				await wait(250);
				await b.screenshot(`${process.env.DAEMON_SHOTS}/${name}.png`);
			}
		};
		const tab = async (name: string) => {
			await b.click(`[data-tab="${name}"]`);
			await see(`document.querySelector('[data-daemon-pane="${name}"]')`);
		};
		const input = async (name: string, value: string) => {
			await see(`document.querySelector('[data-input="${name}"]')`);
			await b.evaluate(
				`(()=>{const a=document.querySelector('[data-input="${name}"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(a,${JSON.stringify(value)});a.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
			);
		};
		const click = async (selector: string) => {
			await see(`document.querySelector('${selector}')`);
			await b.click(selector);
		};
		const confirm = async () => {
			await click("[data-things-confirm-go]");
			await see(`!document.querySelector('[data-things-confirm-go]')`);
		};
		const fits = async () =>
			assert.equal(
				await b.evaluate(
					`(()=>{const a=document.querySelector('[data-daemon-pane]');return a.scrollWidth<=a.clientWidth+1&&a.lastElementChild.scrollWidth<=a.lastElementChild.clientWidth+1&&document.documentElement.scrollWidth<=window.innerWidth})()`,
				),
				true,
			);
		await see(`document.querySelector('[data-daemon-pane="overview"]')`);
		await shot("empty");
		await tab("source");
		await see(`document.querySelector('[data-source-view] [data-code-look=colored]')`);
		await shot("source");
		await click("[data-check]");
		await see(`document.querySelector('[data-checked=true]')`);
		await click("[data-edit=source]");
		const text = String(await b.evaluate(`document.querySelector('[data-input="source"]').value`));
		assert.ok(text.includes("sleep"));
		await input("source", text.replace("Tick", "Heartbeat"));
		await see(`!document.querySelector('[data-checked]')`);
		await shot("editing");
		await tab("overview");
		await tab("source");
		await see(`document.querySelector('[data-input="source"]')?.value.includes('Heartbeat')`);
		await click("[data-save]:enabled");
		await see(
			`document.querySelector('[data-start]:enabled') && document.querySelector('[data-source-view]')?.innerText.includes('Heartbeat')`,
		);
		await tab("config");
		await see(`document.querySelector('[data-json] [data-code-look=colored]')`);
		await click("[data-edit=config]");
		await input("config", "null");
		await see(`document.querySelector('[data-save]:disabled') && document.body.innerText.includes('JSON object')`);
		await input("config", '{"intervalMs":150}');
		await click("[data-save]:enabled");
		await see(
			`document.querySelector('[data-start]:enabled') && document.querySelector('[data-json]')?.innerText.includes('150')`,
		);
		await click("[data-start]");
		await confirm();
		await see(`document.querySelector('[data-phase=running]')`);
		await tab("overview");
		await see(`document.querySelector('[data-state]')?.innerText.includes('ticks')`);
		await see(`document.querySelector('[data-logs]')?.innerText.includes('Heartbeat')`);
		await wait(500);
		await see(`document.querySelector('[data-daemon-pane] dl')?.innerText.includes('v3')`);
		await shot("overview");
		for (const [selector, label] of [
			["[data-stop]", "Stop"],
			["[data-start]", "Restart"],
		] as const) {
			const { x, y, width, height } = await b.box(selector);
			await b.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + width / 2, y: y + height / 2 });
			await see(`Array.from(document.querySelectorAll('[data-daemon-tip]')).some(t=>t.textContent==='${label}')`);
			assert.equal(await b.evaluate(`document.querySelector('${selector}').getAttribute('aria-label')`), label);
		}
		await shot("tooltip");
		await fits();
		await tab("config");
		await click("[data-edit=config]");
		await input("config", '{"intervalMs":1000}');
		await click("[data-save]:enabled");
		await see(`document.querySelector('[data-start]')?.getAttribute('aria-label')==='Restart and apply changes'`);
		assert.equal(await b.evaluate(`document.querySelector('[data-daemon-pane]').innerText.match(/v[34]/g)`), null);
		await shot("pending");
		await tab("overview");
		await see(`['v3','v4'].every(v=>document.querySelector('[data-daemon-pane] dl')?.innerText.includes(v))`);
		await tab("config");
		await click("[data-start]");
		await confirm();
		await tab("logs");
		await see(`document.querySelector('[data-logs]')?.innerText.includes('Started v4')`);
		await b.size(PHONE);
		await b.reload();
		await see(`document.querySelector('[data-daemon-pane=logs]')`);
		await fits();
		await tab("source");
		await see(`document.querySelector('[data-source-view] [data-code-look=colored]')`);
		await shot("mobile");
		await fits();
		await click("[data-edit=source]");
		await input(
			"source",
			`import type { Factory } from "pi-roam-daemons/scope";

const main: Factory = (self, { std }) => {
  self.onLive(async ctx => {
    await std.session.send({
      conversation: 7678,
      text: "Monitor online.",
      mode: "ridealong",
    }, ctx);
  });
};
export default main;`,
		);
		await click("[data-check]");
		await see(`document.querySelector('[data-checked=false]')?.textContent.includes('TS2322')`);
		await click("[data-severity=error]");
		await see(
			`document.activeElement.value?.slice(document.activeElement.selectionStart,document.activeElement.selectionEnd)==='conversation'`,
		);
		await fits();
		await shot("diagnostics");
		await click("[data-preview]");
		await see(`document.querySelector('[data-number="6"][data-problem]')`);
		if (process.env.DAEMON_SHOTS) {
			await b.size(DESKTOP);
			await shot("check-preview");
			await b.size(PHONE);
		}
		await click("[data-save]");
		await see(`document.querySelector('[data-daemon-confirm=stopSave]')`);
		await click("[data-things-confirm-cancel]");
		await click("[data-cancel]");
		await confirm();
		await see(
			`!document.querySelector('[data-things-confirm-go]') && document.querySelector('[data-phase=running]')`,
		);
		await tab("overview");
		await shot("mobile-overview");
		await click("[data-stop]");
		await see(`document.querySelector('[data-phase=stopped]')`);
		// 在隔离对象内检查真实长文件的软折行、预览和深色主题，不执行监听程序。
		await tab("source");
		await click("[data-edit=source]");
		const watcher = await readFile(new URL("../examples/document-watch-directed.ts", import.meta.url), "utf8");
		await input("source", watcher);
		await click("[data-preview]");
		await see(`document.querySelector('[data-source-view] [data-code-look=colored]')`);
		await fits();
		await click("[data-save]:enabled");
		await see(`document.querySelector('[data-edit=source]') && document.querySelector('[data-phase=stopped]')`);
		// 不只检查首块标记：滚动之前，第二块的关键字就应该有实际颜色。
		const colored = (n: number) =>
			`new Set(Array.from(document.querySelectorAll('[data-source-view] [data-number="${n}"] span'),el=>getComputedStyle(el).color)).size > 1`;
		const checkScroll = async () => {
			const last = watcher.trimEnd().split("\n").length;
			await see(colored(last));
			for (const n of [65, last, 1]) {
				await b.evaluate(
					`(document.querySelector('[data-source-view] [data-number="${n}"]').scrollIntoView({block:'center',behavior:'instant'}),true)`,
				);
				await see(colored(n));
			}
		};
		await shot("watch-phone");
		await checkScroll();
		await fits();
		await b.size(DESKTOP);
		await b.reload();
		await see(`document.querySelector('[data-source-view] [data-code-look=colored]')`);
		await fits();
		await shot("watch");
		await tab("dependencies");
		await click("[data-edit=dependencies]");
		await input("dependencies", '{"@nats-io/kv":"latest"}');
		await see(
			`document.querySelector('[data-save]:disabled') && document.body.innerText.includes('exact npm version')`,
		);
		await input("dependencies", '{"@nats-io/transport-node":"3.5.0","@nats-io/kv":"3.5.0"}');
		await click("[data-save]:enabled");
		await see(`document.querySelector('[data-dependencies]')?.innerText.includes('@nats-io/kv')`);
		await fits();
		await click("[data-prepare]");
		await see(`document.querySelector('[data-daemon-confirm=prepare]')`);
		if (process.env.DAEMON_NPM_TESTS === "1") {
			await confirm();
			await see(`document.querySelector('[data-start]:enabled') && document.querySelector('details')`);
			await shot("dependencies");
			await click("[data-daemon-pane] summary");
			await see(`document.querySelector('details[open]')?.innerText.includes('lockfileVersion')`);
		} else await click("[data-things-confirm-cancel]");
		await tab("source");

		await b.colorScheme("dark");
		await shot("watch-dark");
		await checkScroll();
		const content = await b.evaluate(
			`Array.from(document.querySelectorAll('[data-number]'),line=>line.textContent).join('\\n')`,
		);
		assert.equal(content, watcher);
		await click("[data-edit=source]");
		await input("source", "draft");
		await click("[data-cancel]");
		await confirm();
		await see(`document.querySelector('[data-source-view]')?.innerText.includes('diff(')`);
		assert.deepEqual(b.errors, []);
	} finally {
		await page.close(ctx);
	}
});
