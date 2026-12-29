import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { DaemonId } from "../contract.ts";
import { createSessionModule } from "./session.ts";

// Bound once per activation. Routine contexts must never be captured here.
export interface StdEnvironment {
	readonly thing: DaemonId;
	readonly workspace: WorkspaceId;
	assertActive(): void;
}

export function createStd(env: StdEnvironment) {
	return Object.freeze({ session: createSessionModule(env) });
}

export type Std = ReturnType<typeof createStd>;
