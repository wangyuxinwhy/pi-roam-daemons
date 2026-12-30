import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Daemon } from "../contract.ts";
import { checkLock } from "../dependencies/environment.ts";
import { dependenciesOf } from "../dependencies/spec.ts";
import { root } from "./plugin-root.ts";

const integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
const pkg = { version: "1.2.3", resolved: "https://registry.npmjs.org/a/-/a-1.2.3.tgz", integrity };
it("only exact public npm dependencies and integrity-pinned registry locks", () => {
	for (const name of [
		"../x",
		"node:fs",
		"name/path",
		"@earendil-works/pi-roam",
		"x?y",
		"@scope/../x",
		"https://example.org/a",
	])
		assert.throws(() => dependenciesOf({ [name]: "1.0.0" }));
	for (const bad of ["1", "1.x", "latest", "^1.2.3", "0.0.01", "file:../x", "github:owner/package", null])
		assert.throws(() => dependenciesOf({ a: bad }));
	const deps = dependenciesOf({ a: "1.2.3" });
	const check = (entry: object) =>
		checkLock(
			JSON.stringify({
				lockfileVersion: 3,
				packages: { "": { dependencies: deps }, "node_modules/a": pkg, "node_modules/b": entry },
			}),
			deps,
		);
	assert.equal(check(pkg), 2);
	for (const patch of [
		{ link: true },
		{ integrity: "" },
		{ resolved: "file:local" },
		{ resolved: "https://registry.npmjs.org.example.com" },
		{ hasInstallScript: true },
	])
		assert.throws(() => check({ ...pkg, ...patch }));
});

// A process fixture rather than a network dependency: assert how npm is invoked and expose both ESM and CJS.
const fixture = `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args[0]==='--version'){console.log('11.21.3');process.exit(0)}
for(const arg of ['--ignore-scripts','--allow-remote=none','--allow-git=none','--allow-file=none','--allow-directory=none','--registry=https://registry.npmjs.org/']) if(!args.includes(arg))process.exit(2);
if(process.env.NPM_TOKEN || process.env.NODE_OPTIONS)process.exit(3);
const {dependencies}=JSON.parse(fs.readFileSync('package.json','utf8'));
const version=dependencies.demo;
if(version==='9.0.0')process.exit(1);
const entry={...${JSON.stringify(pkg)},version};
if(args[0]==='install'&&args.includes('--package-lock-only')){
 fs.writeFileSync('package-lock.json',JSON.stringify({lockfileVersion:3,packages:{'':{dependencies},'node_modules/demo':entry,'node_modules/indirect':entry}}));
}else if(args[0]==='ci'){
 fs.mkdirSync('node_modules/demo',{recursive:true});
 fs.writeFileSync('node_modules/demo/package.json',JSON.stringify({name:'demo',version,exports:{'.':{import:'./index.mjs',require:'./wrong.cjs'},'./extra':'./extra.cjs','./trap':'./trap.mjs'}}));
 fs.writeFileSync('node_modules/demo/index.d.mts','export declare const version:'+JSON.stringify(version)+';');
 fs.writeFileSync('node_modules/demo/index.mjs','export const version='+JSON.stringify(version));
 fs.writeFileSync('node_modules/demo/trap.mjs','throw Error("check must not import this module")');
 fs.writeFileSync('node_modules/demo/trap.d.mts','export {};');
 fs.writeFileSync('node_modules/demo/extra.cjs','module.exports = 7');
}else process.exit(4);
`;
const source = `import { version } from "demo";
import extra from "demo/extra";
export default function main(self,{state}) {
 self.onLive(async ctx=>state.update(()=>({version,extra}),ctx));
}`;

it("independent versions, shared immutable installs, revision-bound offline start and failed preparation", async () => {
	const bin = await mkdtemp(join(tmpdir(), "daemon-npm-"));
	const original = process.env.PATH;
	await writeFile(join(bin, "npm"), fixture, { mode: 0o700 });
	process.env.PATH = `${bin}:${original}`;
	let t = await testServer({ plugins: [root] }, ctx);
	try {
		const user = await owner(t, ctx);
		const create = async (version: string) =>
			t.host.root(async (c) => {
				const things = await c.get(Things, {}),
					workspace = await things.pi({}, c);
				const { thing } = await makeThing(
					things,
					Daemon,
					{
						workspace,
						name: "Example",
						input: { source, dependencies: { demo: version } },
						by: { kind: "person", person: user.person },
					},
					c,
				);
				return { thing, workspace };
			}, ctx);
		const a = await create("1.0.0"),
			b = await create("2.0.0"),
			other = await create("1.0.0");
		const runtime = await t.host.registry(ServerRuntime, ctx);
		const cache = join(runtime.value.cacheDir, "local.daemons", "environments");
		await t.host.root(
			async (c) => {
				const A = withTicks(await c.get(Daemon.contract, a), "manage")!;
				const B = withTicks(await c.get(Daemon.contract, b), "manage")!;
				const C = withTicks(await c.get(Daemon.contract, other), "manage")!;
				assert.equal((await A.check({ revision: 1 }, c)).diagnostics[0]?.code, "DAEMON005");
				await assert.rejects(A.start({ revision: 1 }, c), /Prepare dependencies/);
				const [first, second] = await Promise.all([A.prepare({ revision: 1 }, c), C.prepare({ revision: 1 }, c)]);
				assert.equal(first.revision, 2);
				assert.equal(first.total, 2);
				assert.notEqual(first.cached, second.cached);
				assert.equal(A.definition.value.lock?.id, C.definition.value.lock?.id);
				await assert.rejects(A.start({ revision: 1 }, c), /Revision/);
				const installed = await B.prepare({ revision: 1 }, c);
				assert.equal(installed.revision, 2);
				assert.notEqual(A.definition.value.lock?.id, B.definition.value.lock?.id);
				const query = {
					revision: 2,
					source: `import 'demo/trap';import {version} from 'demo';const pinned:"1.0.0"=version;export default function main(){}`,
				};
				assert.deepEqual((await A.check(query, c)).diagnostics, []);
				assert.equal((await B.check(query, c)).diagnostics[0]?.code, "TS2322");
				assert.deepEqual(await B.prepare({ revision: 2 }, c), { revision: 2, total: 2, cached: true });
				await A.start({ revision: 2 }, c);
				await B.start({ revision: 2 }, c);
				await until(A.data, (d) => d.version === "1.0.0", within("first SDK", c));
				await until(B.data, (d) => d.version === "2.0.0", within("second SDK", c));
				assert.equal(A.data.value.extra, 7);
				await B.dependencies({ revision: 2, dependencies: { demo: "2.0.0" } }, c);

				assert.equal(B.definition.value.lock?.total, 2);
				const start = A.report.value.started;
				await A.dependencies({ revision: 2, dependencies: { demo: "9.0.0" } }, c);
				await assert.rejects(A.prepare({ revision: 3 }, c), /npm install failed/);
				assert.match(A.report.value.dependencyError, /npm install failed/);
				await assert.rejects(A.restart({ revision: 3 }, c), /Prepare dependencies/);
				assert.equal(A.report.value.started, start);
				assert.equal(A.report.value.activeRevision, 2);
				await A.dependencies({ revision: 3, dependencies: { demo: "2.0.0" } }, c);
				const prep = A.prepare({ revision: 4 }, c);
				await until(A.report, (r) => r.preparing, within("prepare", c));
				await A.stop(c);
				assert.equal(A.report.value.phase, "stopped");
				assert.equal((await prep).revision, 5);
				assert.equal(B.report.value.phase, "running");
				await C.edit({ revision: 2, source: source.replace('"demo"', '"indirect"') }, c);
				await assert.rejects(C.start({ revision: 3 }, c), /Undeclared/);
				await C.edit({ revision: 3, source: source.replace('"demo"', '"demo/../indirect"') }, c);
				await assert.rejects(C.start({ revision: 4 }, c), /unsupported/);
				const stale = C.prepare({ revision: 4 }, c);
				const refused = assert.rejects(stale);
				await until(C.report, (r) => r.preparing, within("in-flight preparation", c));
				await assert.rejects(C.prepare({ revision: 4 }, c), /already preparing/);
				await C.configure({ revision: 4, config: { edited: true } }, c);
				await refused;
				assert.equal(C.definition.value.revision, 5);
				const dir = join(cache, C.definition.value.lock!.id);
				await writeFile(join(dir, "node_modules/demo/index.mjs"), "throw Error('must not execute')");
				assert.equal((await C.check({ revision: 5 }, c)).diagnostics[0]?.code, "DAEMON005");
				await assert.rejects(C.start({ revision: 5 }, c), /cache changed/);
				await rm(dir, { recursive: true });
				await assert.rejects(C.start({ revision: 5 }, c), /cache missing/);
				assert.equal((await C.prepare({ revision: 5 }, c)).revision, 5);
			},
			ctx,
			{ principal: user },
		);
		await writeFile(join(bin, "npm"), "#!/bin/sh\nexit 1\n");
		t = await t.restart(ctx);
		await t.host.root(
			async (c) => {
				const A = withTicks(await c.get(Daemon.contract, a), "manage")!;
				assert.equal(A.definition.value.revision, 5);
				assert.equal(A.report.value.phase, "stopped");
				await A.start({ revision: 5 }, c);
				await until(A.data, (d) => d.version === "2.0.0", within("offline locked start", c));
				await A.stop(c);
			},
			ctx,
			{ principal: user },
		);
	} finally {
		process.env.PATH = original;
		await t.close(ctx);
		await rm(bin, { recursive: true, force: true });
	}
});

it(
	"public npm → isolated Pi plugin → native NATS ESM imports",
	{ skip: process.env.DAEMON_NPM_TESTS !== "1" },
	async () => {
		const t = await testServer({ plugins: [root] }, ctx);
		try {
			const user = await owner(t, ctx);
			const source = `import { connect } from "@nats-io/transport-node";
 import { Kvm } from "@nats-io/kv";
 export default function main(self,{state}){self.onLive(async ctx=>state.update(()=>({sdk:typeof connect === 'function' && typeof Kvm.prototype.open === 'function'}),ctx))}`;
			const params = await t.host.root(async (c) => {
				const things = await c.get(Things, {}),
					workspace = await things.pi({}, c);
				const { thing } = await makeThing(
					things,
					Daemon,
					{
						workspace,
						name: "NATS",
						input: { source, dependencies: { "@nats-io/kv": "3.5.0", "@nats-io/transport-node": "3.5.0" } },
						by: { kind: "person", person: user.person },
					},
					c,
				);
				return { thing, workspace };
			}, ctx);
			await t.host.root(
				async (c) => {
					const v = withTicks(await c.get(Daemon.contract, params), "manage")!;
					const prepared = await v.prepare({ revision: 1 }, c);
					assert.ok(prepared.total >= 2);
					const sdkCheck = await v.check(
						{
							revision: prepared.revision,
							source: `import {connect} from "@nats-io/transport-node";
 import {Kvm} from "@nats-io/kv";
 import type {Factory} from "pi-roam-daemons/scope";
 const main:Factory=(self)=>{ self.onLive(async()=>{const nc=await connect(); await new Kvm(nc).openBucket("metrics");}); };
 export default main;`,
						},
						c,
					);
					assert.deepEqual(
						sdkCheck.diagnostics.map((d) => d.code),
						["TS2339"],
					);
					assert.match(sdkCheck.diagnostics[0]!.message, /openBucket/);
					await v.start({ revision: prepared.revision }, c);
					await until(v.data, (d) => "sdk" in d, within("NATS", c));
					assert.equal(v.data.value.sdk, true);
					await v.stop(c);
				},
				ctx,
				{ principal: user },
			);
		} finally {
			await t.close(ctx);
		}
	},
);
