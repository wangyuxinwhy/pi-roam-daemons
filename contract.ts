import {
	arr,
	bool,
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
export const Dependencies = map(str({ min: 1, max: 128 }));
export type Dependencies = Static<typeof Dependencies>;
export const DependencyLock = obj({
	id: str(),
	npm: str(),
	tree: str(),
	total: int({ min: 1 }),
	lockfile: str({ max: 524288 }),
});
export type DependencyLock = Static<typeof DependencyLock>;
export const Prepared = obj({ revision: Version, cached: bool(), total: int({ min: 0 }) });
// A revision covers the full executable graph, not only its direct dependencies.
export const Definition = obj({
	source: Source,
	config: Data,
	revision: Version,
	dependencies: Dependencies,
	lock: union([DependencyLock, nul()]),
});
export type Definition = Static<typeof Definition>;
export const Logs = arr(obj({ at: int(), text: str() }));
export const Report = obj({
	phase: union([lit("stopped"), lit("starting"), lit("running"), lit("failed")]),
	activeRevision: union([Version, nul()]),
	started: int(),
	error: str(),
	logs: Logs,
	preparing: bool(),
	dependencyError: str(),
});
export type Report = Static<typeof Report>;
export function dependencyStatus({ dependencies, lock }: Definition, report: Report) {
	const direct = Object.keys(dependencies).length;
	const status: "ready" | "unprepared" | "preparing" | "failed" = report.preparing
		? "preparing"
		: report.dependencyError
			? "failed"
			: direct && !lock
				? "unprepared"
				: "ready";
	return { direct, total: lock?.total ?? 0, status };
}
export const CheckInput = { revision: Version, source: opt(str({ max: 64000 })) };
export const Diagnostic = obj({
	severity: union([lit("error"), lit("warning"), lit("info")]),
	code: str(),
	message: str(),
	line: opt(int({ min: 1 })),
	column: opt(int({ min: 1 })),
	length: opt(int({ min: 0 })),
});
export type Diagnostic = Static<typeof Diagnostic>;
export const CheckResult = obj({ revision: Version, ok: bool(), diagnostics: arr(Diagnostic) });
export type CheckResult = Static<typeof CheckResult>;
export const DaemonView = p.view("daemon");
export const Daemon = p.thing("daemon", {
	version: 3,
	make: { atLeast: editor },
	input: obj({ source: opt(Source), config: opt(Data), dependencies: opt(Dependencies) }),
	state: { definition: Definition, data: Data, report: Report },
	methods: {
		check: method(obj(CheckInput), CheckResult),
		edit: method(obj({ revision: Version, source: Source })),
		dependencies: method(obj({ revision: Version, dependencies: Dependencies })),
		prepare: method(obj({ revision: Version }), Prepared),
		configure: method(obj({ revision: Version, config: Data })),
		start: method(obj({ revision: Version })),
		stop: method(),
		restart: method(obj({ revision: Version })),
	},
	ticks: {
		read: { label: messages.message("read"), gives: ["definition", "data", "report"], atLeast: viewer },
		manage: {
			label: messages.message("edit"),
			gives: ["read", "check", "edit", "configure", "dependencies", "prepare", "start", "stop", "restart"],
			atLeast: editor,
		},
	},
});
export type DaemonId = IdOf<typeof Daemon>;
export const DaemonId = str<DaemonId>();
