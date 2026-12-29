import type { Ctx, PiRoamPrincipal, Self, ThingValueAt, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { DaemonId, Data } from "./contract.ts";
import type { Std } from "./std/index.ts";

export type { Std } from "./std/index.ts";
export type { DeliveryMode, SendOptions } from "./std/session.ts";
export type Context = Ctx<PiRoamPrincipal>;
type FrozenJson = null | boolean | number | string | readonly FrozenJson[] | { readonly [key: string]: FrozenJson };
export type DaemonScope = {
	readonly std: Std;
	readonly thing: DaemonId;
	readonly workspace: WorkspaceId;
	// 当前代次的不可变配置快照，不会随外部 configure 偷偷改变。
	readonly config: Readonly<Record<string, FrozenJson>>;
	readonly state: ThingValueAt<Data>;
	log(...values: unknown[]): void;
	// 仅请求停止本代次；先 await 完成必要写入，再调用它并返回。
	stop(): void;
};
export type Factory = (self: Self<PiRoamPrincipal>, daemon: DaemonScope) => void;
