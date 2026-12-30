# std.session

Deliver a message to an explicit conversation in the daemon's home session. Choose whether to request work or just add context.

## send

`std.session.send(options: SendOptions, ctx: Context): Promise<void>`

```ts
interface SendOptions {
  conversation: string;
  text: string;
  mode?: "steer" | "followUp" | "ridealong";
  requestId?: string;
}
```

| Mode | Idle | Busy |
| --- | --- | --- |
| `steer` | Start a run | Deliver at the next steering opportunity |
| `followUp` (default) | Start a run | Queue behind the current run |
| `ridealong` | Append to the transcript without a run | Queue a context write for a later boundary, not a follow-up |

Use `ridealong` explicitly for context only. It may start the session worker to persist the message, but does not request model execution. If an idle conversation has retained inputs (e.g. after Stop), the write rejects rather than flushing the queue. There is no fallback to active delivery.

- `conversation` must be a positive decimal key as a string, not a number or name. Resolve it in the home session. No fallback to main. A daemon in a project or Pi root cannot send.
- `text` is nonempty, at most 1,000,000 characters. Messages carry a plugin sender identifying the daemon by ID. Treat external text as untrusted data.
- `requestId` defaults to a new UUID. For retries, provide the same nonempty ID for the same event, conversation and mode. IDs are prefixed with the daemon ID and `:` (200 characters total). Use a fresh ID for a new event.
- Pass the current routine's `ctx`. The promise resolves on acceptance, **not** on reply. Invalid targets, unsafe passive writes, and delivery errors reject. Cancellation does not undo accepted messages. Delivery and `state.update` are separate operations.

### Example

Set `config.conversation` to the destination key. This one-shot daemon appends a note on launch without asking for a reply.

```ts
import type { Factory } from "pi-roam-daemons/scope";

const main: Factory = (self, { std, config, stop }) => {
  const { conversation } = config;
  if (typeof conversation !== "string") throw new Error("Missing conversation key");
  self.onLive(async ctx => {
    await std.session.send({ conversation, text: "Monitor online.", mode: "ridealong" }, ctx);
    stop();
  });
};
export default main;
```

For filtering, debouncing and sending diffs, see the [directed document watcher](../examples/document-watch-directed.ts).
