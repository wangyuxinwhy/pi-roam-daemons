// Web 只管理当前 Thing。概览、源码、配置、日志是同一对象的不同视角，跟随 Pi 的地址和后退。
import { CopyButton, IconButton, type IconButtonProps, Tabs, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	BoltIcon,
	CheckIcon,
	ChevronRightIcon,
	CloseIcon,
	CodeLines,
	CodeText,
	ConfirmSheet,
	DownloadIcon,
	EditIcon,
	ErrorLine,
	MonitoringIcon,
	RestartAltIcon,
	type RouteShape,
	type ShownLines,
	StopCircleIcon,
	TaskAltIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useCodeColors,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { memo, type ReactElement, useMemo, useRef, useState } from "react";
import {
	type CheckResult,
	Daemon,
	DaemonView,
	type Data,
	type Diagnostic,
	dependencyStatus,
	messages,
	type Report,
} from "./contract.ts";
import styles from "./daemon.module.css";
import { dependenciesOf } from "./dependencies/spec.ts";

const tabs = {
	overview: "Overview",
	source: "Source",
	dependencies: "Dependencies",
	config: "Config",
	logs: "Logs",
} as const;
type Tab = keyof typeof tabs;
const names = Object.keys(tabs) as Tab[];
const routeShape: RouteShape<Tab> = {
	parse: (parts) => {
		const section = parts[0] ?? "overview";
		if (parts.length > 1 || !Object.hasOwn(tabs, section)) return undefined;
		return { value: section as Tab, inner: [] };
	},
	format: (tab) => (tab === "overview" ? [] : [tab]),
};
const read = ["name", "definition", "data", "report"] as const;
type Props = ThingViewProps<typeof Daemon, typeof read, Tab>;
export default defineFacet((_host, self) => {
	const face = { title: messages.message("title"), icon: MonitoringIcon };
	thingPage(self, Daemon, {
		...face,
		views: [
			{
				id: DaemonView,
				title: messages.message("view"),
				area: "main",
				component: Screen,
				read,
				route: routeShape,
				keepMounted: true,
			},
		],
	});
	thingMention(self, Daemon, face);
	self.contribute(Translations, messages.translations);
});
function Screen(props: Props) {
	return <Pane key={props.thing} {...props} />;
}
const phases = { stopped: "Stopped", starting: "Starting", running: "Running", failed: "Failed" };
const moment = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium", hour12: false });
const clock = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium", hour12: false });
// 视觉提示和无障碍名称保持一致。触屏上，涉及执行代码的操作仍需确认。
function Hint({ label, children }: { label: string; children: ReactElement }) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children} />
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup data-daemon-tip="">{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
function Action({ label, ...props }: IconButtonProps & { label: string }) {
	return (
		<Hint label={label}>
			<IconButton {...props} aria-label={label} hierarchy="tertiary" density="compact" />
		</Hint>
	);
}
function Copy({ what, text }: { what: string; text: string }) {
	const label = `Copy ${what.toLowerCase()}`;
	return (
		<Hint label={label}>
			<CopyButton aria-label={label} title="" density="compact" value={text} />
		</Hint>
	);
}

// 只给逻辑行编号，软折行不重编号。用 Pi 同一页的 Shiki，语法加载前直接展示原文。
const Source = memo(function Source({ text, problems }: { text: string; problems?: Diagnostic[] }) {
	const marked = useMemo(() => new Set(problems?.map((d) => d.line)), [problems]);
	const lines = useMemo(() => text.split("\n"), [text]);
	const [shown, setShown] = useState<ShownLines>();
	// 常规脚本整份着色，不依赖滚动观察器；大文件仍按可见区域控制 DOM 规模。
	const whole = text.length <= 16384;
	const colors = useCodeColors(text, "typescript", whole ? { from: 0, to: lines.length } : shown);
	return (
		<pre
			data-source-view=""
			data-long={lines.length >= 10000 ? "" : undefined}
			className={styles.code}
			data-selectable=""
		>
			<CodeLines
				lines={lines}
				colors={colors}
				onShown={(range) => {
					if (!whole) setShown(range);
				}}
				line={(i, content) => (
					<span className={styles.line} data-number={i + 1} data-problem={marked.has(i + 1) ? "" : undefined}>
						{content}
					</span>
				)}
			/>
		</pre>
	);
});
const Json = memo(function Json({ text }: { text: string }) {
	return (
		<pre data-json="" data-selectable="" className={styles.code}>
			<CodeText code={text} language="json" />
		</pre>
	);
});
function Logs({ logs }: { logs: Report["logs"] }) {
	if (!logs.length) return <p className={styles.note}>No logs yet</p>;
	return (
		<table className={styles.logs} data-logs="">
			<thead>
				<tr>
					<th>Time</th>
					<th>Message</th>
				</tr>
			</thead>
			<tbody>
				{logs.toReversed().map(({ at, text }, i) => (
					<tr key={`${at}-${logs.length - i}`}>
						<td>
							<time title={moment.format(at)} dateTime={new Date(at).toISOString()}>
								{clock.format(at)}
							</time>
						</td>
						<td>{text}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

type Field = "source" | "config" | "dependencies";
type Draft = { field: Field; revision: number; text: string; original: string; preview: boolean };
type Ask = { kind: "start" | "restart" | "stopSave" | "discard" | "prepare"; revision: number };
function configOf(text: string): { value?: Data; error?: string } {
	try {
		const value = JSON.parse(text);
		if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "Expected a JSON object." };
		if (new TextEncoder().encode(JSON.stringify(value)).length > 65536) return { error: "Config exceeds 64 KiB." };
		return { value };
	} catch (e) {
		return { error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
	}
}
function dependencyError(text: string) {
	try {
		dependenciesOf(JSON.parse(text));
		return undefined;
	} catch (e) {
		return e instanceof Error ? e.message : "Invalid dependencies";
	}
}
function Pane({ held, route }: Props) {
	const { name, definition, data, report } = held.data;
	const { revision, source, dependencies, lock } = definition;
	const { direct, status: packageState, total } = dependencyStatus(definition, report);
	const needsPrepare = packageState === "unprepared" || packageState === "failed";
	const summary = {
		ready: direct ? `${direct} direct · ${total} locked` : "No dependencies",
		preparing: "Preparing…",
		unprepared: "Not prepared",
		failed: "Failed",
	}[packageState];
	const manifest = useMemo(() => JSON.stringify(dependencies, null, 2), [dependencies]);
	const { phase, activeRevision, logs, started } = report;
	const live = phase === "running" || phase === "starting";
	const pending = live && activeRevision !== revision;
	const manage = held.can.manage;
	const save = useAction(held),
		stop = useAction(held);
	const [draft, setDraft] = useState<Draft>();
	const [ask, setAsk] = useState<Ask>();
	const filePane = useRef<HTMLElement>(null);
	const checking = useAction(held);
	const [checked, setChecked] = useState<{ text: string; revision: number; result?: CheckResult; error?: string }>();
	const section = route.value;
	const field = section === "config" || section === "source" || section === "dependencies" ? section : undefined;
	const config = useMemo(() => JSON.stringify(definition.config, null, 2), [definition.config]);
	const state = useMemo(() => JSON.stringify(data, null, 2), [data]);
	const dirty = !!draft && draft.text !== draft.original;
	const conflict = !!draft && draft.revision !== revision;
	const editing = draft && draft.field === section ? draft : undefined;
	const originalOf = (field?: Field) => (field === "source" ? source : field === "dependencies" ? manifest : config);
	const text = editing?.text ?? originalOf(field);
	const current = field === "source" && checked?.text === text && checked.revision === revision ? checked : undefined;
	async function check() {
		if (!manage || checking.pending || conflict) return;
		setChecked(undefined);
		const outcome = await checking.run((ctx) =>
			manage.check(editing ? { revision, source: text } : { revision }, ctx),
		);
		if (outcome.kind === "done") setChecked({ text, revision, result: outcome.value });
		if (outcome.kind === "failed") setChecked({ text, revision, error: outcome.error });
	}
	function locate(d: Diagnostic) {
		if (!d.line) return;
		const pane = filePane.current;
		const input = pane?.querySelector<HTMLTextAreaElement>('textarea[data-input="source"]');
		if (!input) {
			pane?.querySelector(`[data-number="${d.line}"]`)?.scrollIntoView({ block: "center" });
			return;
		}
		const offset =
			text
				.split("\n")
				.slice(0, d.line - 1)
				.reduce((n, line) => n + line.length + 1, 0) +
			(d.column ?? 1) -
			1;
		input.focus();
		input.setSelectionRange(offset, offset + (d.length ?? 0));
	}
	const json = useMemo(() => configOf(draft?.field === "config" ? draft.text : config), [draft, config]);
	const error =
		editing?.field === "dependencies"
			? dependencyError(editing.text)
			: editing?.field === "config"
				? json.error
				: editing && !editing.text.trim()
					? "Source is empty."
					: undefined;
	const busy = stop.pending || save.pending || phase === "starting";
	const askFor = (kind: Ask["kind"]) => setAsk({ kind, revision });
	function begin(field: Field) {
		const original = originalOf(field);
		setDraft({ field, original, text: original, revision, preview: false });
	}
	async function commit() {
		if (!manage || !editing || !dirty || conflict || error || busy) return;
		if (editing.field === "source" && live) {
			askFor("stopSave");
			return;
		}

		const result = await save.run((ctx) => {
			if (editing.field === "source") return manage.edit({ revision, source: editing.text }, ctx);
			if (editing.field === "dependencies")
				return manage.dependencies({ revision, dependencies: dependenciesOf(JSON.parse(editing.text)) }, ctx);
			if (!json.value) throw new Error("Expected a JSON object.");
			return manage.configure({ revision, config: json.value }, ctx);
		});
		if (result.kind === "done") setDraft(undefined);
	}
	const canLaunch = !!manage && !busy && !dirty && !needsPrepare && !report.preparing;
	const launch = manage && (
		<Action
			label={live ? (pending ? "Restart and apply changes" : "Restart") : "Start"}
			data-start=""
			disabled={!canLaunch}
			onClick={() => askFor(live ? "restart" : "start")}
		>
			{live ? <RestartAltIcon /> : <BoltIcon />}
		</Action>
	);
	const status = (
		<output className={styles.status} data-phase={phase}>
			{phases[phase]}
		</output>
	);
	const askStop = ask?.kind === "stopSave";
	const discard = ask?.kind === "discard";
	const preparing = ask?.kind === "prepare";
	const act = preparing
		? "Prepare"
		: discard
			? "Discard"
			: askStop
				? "Stop and save"
				: ask?.kind === "restart"
					? "Restart"
					: "Start";
	return (
		<div className={styles.pane} lang="en" data-daemon-pane={section}>
			<div className={styles.toolbar}>
				<Tabs.Root className={styles.tabs} value={section} onValueChange={(next) => route.go(next as Tab)}>
					<Tabs.List aria-label="Daemon">
						{names.map((tab) => (
							<Tabs.Tab data-tab={tab} key={tab} value={tab}>
								{tabs[tab]}
								{dirty && draft.field === tab ? " *" : ""}
							</Tabs.Tab>
						))}
						<Tabs.Indicator />
					</Tabs.List>
				</Tabs.Root>
				{status}
			</div>
			<div className={styles.body} key={section}>
				{report.error && <ErrorLine text={report.error} />}
				<ErrorLine text={stop.error} />
				{section === "overview" && (
					<>
						<section className={styles.group}>
							<div className={styles.row}>
								<h3>{name}</h3>
								<div className={styles.actions}>
									{manage && live && (
										<Action
											label="Stop"
											data-stop=""
											disabled={busy}
											aria-busy={stop.pending}
											onClick={() => void stop.run((ctx) => manage.stop(ctx))}
										>
											<StopCircleIcon />
										</Action>
									)}
									{launch}
								</div>
							</div>
							<dl className={styles.pairs}>
								{pending && activeRevision !== null && (
									<>
										<dt>Running version</dt>
										<dd>v{activeRevision}</dd>
									</>
								)}
								<dt>{pending ? "Saved version" : "Version"}</dt>
								<dd>
									v{revision}
									{pending ? " · Pending restart" : ""}
								</dd>
								{direct > 0 && (
									<>
										<dt>Dependencies</dt>
										<dd>{summary}</dd>
									</>
								)}
								{started > 0 && (
									<>
										<dt>{live ? "Started" : "Last started"}</dt>
										<dd>{moment.format(started)}</dd>
									</>
								)}
								{logs.length > 0 && (
									<>
										<dt>Last log</dt>
										<dd>{moment.format(logs[logs.length - 1].at)}</dd>
									</>
								)}
							</dl>
						</section>
						<section className={styles.group}>
							<div className={styles.row}>
								<h3>Recent logs</h3>
								{logs.length > 5 && (
									<Action label="View all logs" onClick={() => route.go("logs")}>
										<ChevronRightIcon />
									</Action>
								)}
							</div>
							<Logs logs={logs.slice(-5)} />
						</section>
						<section className={styles.group} data-state="">
							<div className={styles.row}>
								<h3>State</h3>
								<Copy what="State" text={state} />
							</div>
							{Object.keys(data).length ? <Json text={state} /> : <p className={styles.note}>No data yet</p>}
						</section>
					</>
				)}
				{section === "logs" && (
					<section className={styles.group}>
						<div className={styles.row}>
							<h3>Logs</h3>
							<div className={styles.actions}>
								{logs.length > 0 && (
									<Copy
										what="Logs"
										text={logs
											.toReversed()
											.map((l) => `${moment.format(l.at)}  ${l.text}`)
											.join("\n")}
									/>
								)}
							</div>
						</div>
						<Logs logs={logs} />
					</section>
				)}
				{field && (
					<section className={styles.file} ref={filePane}>
						<div className={styles.row}>
							<span className={styles.label}>
								{field === "dependencies" && !editing ? summary : field === "source" ? "main.ts" : "JSON"}
								{field === "config" && pending && !editing ? " · Pending restart" : ""}
							</span>
							<div className={styles.actions}>
								{manage && field === "source" && (
									<Action
										label="Check TypeScript"
										data-check=""
										aria-busy={checking.pending}
										disabled={checking.pending || conflict || save.pending}
										onClick={() => void check()}
									>
										<TaskAltIcon />
									</Action>
								)}
								{manage &&
									(editing ? (
										<>
											<Action
												label={editing.preview ? "Edit" : "Preview"}
												disabled={save.pending}
												data-preview=""
												onClick={() => setDraft({ ...editing, preview: !editing.preview })}
											>
												{editing.preview ? <EditIcon /> : <VisibilityIcon />}
											</Action>
											<Action
												label="Cancel"
												disabled={save.pending}
												data-cancel=""
												onClick={() => (dirty ? askFor("discard") : setDraft(undefined))}
											>
												<CloseIcon />
											</Action>
											<Action
												label={field === "source" && live ? "Stop and save" : "Save"}
												data-save=""
												aria-busy={save.pending}
												disabled={!dirty || conflict || busy || !!error}
												onClick={() => void commit()}
											>
												<CheckIcon />
											</Action>
										</>
									) : (
										<>
											{!dirty && (
												<Action label="Edit" data-edit={field} disabled={busy} onClick={() => begin(field)}>
													<EditIcon />
												</Action>
											)}
											{field === "dependencies" && direct > 0 && !dirty && (
												<Action
													label="Prepare dependencies"
													data-prepare=""
													disabled={busy || report.preparing}
													aria-busy={report.preparing}
													onClick={() => askFor("prepare")}
												>
													<DownloadIcon />
												</Action>
											)}
											{!dirty && !needsPrepare && (!live || (field !== "source" && pending)) && launch}
										</>
									))}
								<Copy what={tabs[field]} text={text} />
							</div>
						</div>
						{field === "source" && (
							<>
								{checking.pending && <output className={styles.note}>Checking…</output>}
								{current?.error && <ErrorLine text={current.error} />}
								{current?.result && (
									<div className={styles.diagnostics} data-checked={current.result.ok} aria-live="polite">
										{current.result.diagnostics.length === 0
											? "No issues found"
											: current.result.diagnostics.map((d) => (
													<button
														key={`${d.code}:${d.line}:${d.column}:${d.message}`}
														type="button"
														disabled={!d.line}
														onClick={() => locate(d)}
														data-severity={d.severity}
													>
														<span>
															{d.line ? `${d.line}:${d.column} ` : ""}
															{d.code}
														</span>
														{d.message}
													</button>
												))}
									</div>
								)}
							</>
						)}
						{field === "dependencies" && !editing && report.dependencyError && (
							<ErrorLine text={report.dependencyError} />
						)}
						{editing && (
							<ErrorLine
								text={conflict ? "Version conflict. Copy your draft before canceling." : (error ?? save.error)}
							/>
						)}
						{editing && !editing.preview && manage ? (
							<TextArea
								className={styles.editor}
								data-input={field}
								aria-label={
									field === "source"
										? "TypeScript source"
										: field === "dependencies"
											? "npm dependencies"
											: "JSON config"
								}
								monospace
								spellCheck={false}
								autoCapitalize="off"
								autoCorrect="off"
								maxLength={field === "source" ? 64000 : undefined}
								value={text}
								readOnly={save.pending}
								onValueChange={(next: string) => setDraft({ ...editing, text: next })}
								onKeyDown={(event) => {
									if ((event.metaKey || event.ctrlKey) && event.key === "s") {
										event.preventDefault();
										void commit();
									}
								}}
							/>
						) : field === "dependencies" && !editing ? (
							<>
								{direct > 0 && (
									<table data-dependencies="" className={styles.logs}>
										<tbody>
											{Object.entries(dependencies).map(([name, version]) => (
												<tr key={name}>
													<td>{name}</td>
													<td>{version}</td>
												</tr>
											))}
										</tbody>
									</table>
								)}
								{lock && (
									<details className={styles.lock}>
										<summary>package-lock.json</summary>
										<div className={styles.row}>
											<span className={styles.note}>
												npm {lock.npm} · {lock.id.slice(0, 12)}
											</span>
											<Copy what="lockfile" text={lock.lockfile} />
										</div>
										<pre className={styles.code}>{lock.lockfile}</pre>
									</details>
								)}
							</>
						) : field === "source" ? (
							<Source text={text} problems={current?.result?.diagnostics} />
						) : (
							<Json text={text} />
						)}
					</section>
				)}
			</div>
			{ask && (manage || discard) && (
				<ConfirmSheet
					title={
						preparing
							? "Prepare dependencies?"
							: discard
								? "Discard changes?"
								: askStop
									? "Stop and save source?"
									: `${act} “${name}”?`
					}
					act={act}
					danger={discard}
					data={{ "data-daemon-confirm": ask.kind }}
					onClose={() => setAsk(undefined)}
					text={
						preparing
							? `Download packages from the public npm registry without install scripts. This does not start the daemon.`
							: discard
								? "This cannot be undone."
								: askStop
									? "This stops the current run and saves your draft. Start the daemon manually when ready."
									: `${ask.kind === "restart" ? "This stops the current run first. " : ""}${lock ? `This runs code from ${lock.total} locked packages. ` : ""}This code can access local files and Pi data with server privileges.`
					}
					onConfirm={async (ctx) => {
						if (ask.kind === "discard") {
							setDraft(undefined);
							return;
						}
						if (!manage || ask.revision !== revision) throw new Error("The definition changed. Review it again.");
						if (ask.kind === "prepare") {
							await manage.prepare({ revision }, ctx);
							return;
						}
						if (ask.kind === "stopSave") {
							if (editing?.field !== "source" || conflict || !dirty || error)
								throw new Error("Review your draft before saving.");
							await manage.stop(ctx);
							await manage.edit({ revision, source: editing.text }, ctx);
							setDraft(undefined);
							return;
						}
						await manage[ask.kind]({ revision: ask.revision }, ctx);
					}}
				/>
			)}
		</div>
	);
}
