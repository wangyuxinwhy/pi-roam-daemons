# Daemon standard library

Use `scope.std` inside a daemon. Helpers are bound to this daemon and its home workspace. No import, setup or global state is required.

## Modules

| Function | Purpose | Pi doc ID |
| --- | --- | --- |
| [std.session.send](std-session.md#send) | Send to one conversation, with or without requesting a run | `local.daemons:std-session` |

Pass the calling routine's `ctx` as the last argument. Await acceptance and handle rejection in the script. Native Chord APIs remain available. See [Writing a daemon](programming.md) (`local.daemons:programming`) for the factory and lifecycle.

## Lookup in Code Mode

```ts
return (await tools.pi__docs__tools__read({
  doc: "local.daemons:std-session",
  section: "send",
})).text;
```

`std` belongs to the daemon program, not the agent's Code Mode tools.
