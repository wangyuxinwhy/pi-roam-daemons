import { method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SAID_MAX } from "@earendil-works/pi-roam/v1/sessions";
import { DaemonId } from "../contract.ts";
import { daemonsPlugin } from "../plugin.ts";

export const daemonAuthor = (thing: DaemonId) => ({
	kind: "plugin" as const,
	plugin: daemonsPlugin.name,
	name: `Daemon ${thing}`,
});

// Unlike SessionControl.send there is no optional target, author override or active delivery policy.
export const PassiveDelivery = daemonsPlugin.remote("passive-delivery", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		append: method(
			obj({
				thing: DaemonId,
				conversation: ConversationKey,
				text: str({ min: 1, max: SAID_MAX }),
				requestId: str({ min: 1, max: 200 }),
			}),
		),
	},
});
