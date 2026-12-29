import {
	arr,
	editor,
	type IdOf,
	int,
	type JsonValue,
	lit,
	map,
	method,
	nul,
	obj,
	opt,
	type Schema,
	type Static,
	str,
	union,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { daemonsPlugin as p } from "./plugin.ts";

const labels = { title: "Daemon", view: "Daemon", read: "View daemon", edit: "Edit and control daemon" };
export const messages = p.messages({ en: labels, "zh-Hans": labels });
export const Source = str({ min: 1, max: 64000 });
export const Version = int({ min: 1 });
export const Data = map(unknown() as Schema<JsonValue>);
export type Data = Static<typeof Data>;
// 同一个 revision 锁定源码与配置。管理者批准的是这两者的组合，而非任意新配置。
export const Definition = obj({ source: Source, config: Data, revision: Version });
export type Definition = Static<typeof Definition>;
export const Logs = arr(obj({ at: int(), text: str() }));
export const Report = obj({
	phase: union([lit("stopped"), lit("starting"), lit("running"), lit("failed")]),
	activeRevision: union([Version, nul()]),
	started: int(),
	error: str(),
	logs: Logs,
});
export type Report = Static<typeof Report>;
export const DaemonView = p.view("daemon");
export const Daemon = p.thing("daemon", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ source: opt(Source), config: opt(Data) }),
	state: { definition: Definition, data: Data, report: Report },
	methods: {
		edit: method(obj({ revision: Version, source: Source })),
		configure: method(obj({ revision: Version, config: Data })),
		start: method(obj({ revision: Version })),
		stop: method(),
		restart: method(obj({ revision: Version })),
	},
	ticks: {
		read: { label: messages.message("read"), gives: ["definition", "data", "report"], atLeast: viewer },
		manage: {
			label: messages.message("edit"),
			gives: ["read", "edit", "configure", "start", "stop", "restart"],
			atLeast: editor,
		},
	},
});
export type DaemonId = IdOf<typeof Daemon>;
export const DaemonId = str<DaemonId>();
