# npm dependencies

A daemon declares its own direct packages. Built-in `node:` imports, Pi modules and `scope.std` need no declaration. No packages? Start as before, without npm.

## Declare

Edit **Dependencies** or pass `dependencies` to `make`. Use exact versions, not ranges or tags. For example:

```json
{"@nats-io/transport-node":"3.5.0","@nats-io/kv":"3.5.0"}
```

Import the packages in **Source**. This example checks the SDK without opening a network connection:

```ts
import type { Factory } from "pi-roam-daemons/scope";
import { connect } from "@nats-io/transport-node";
import { Kvm } from "@nats-io/kv";

const main: Factory = (self, { log }) => {
  self.onLive(async () => {
    log("NATS SDK", typeof connect, typeof Kvm.prototype.open);
  });
};
export default main;
```

Use normal static imports of direct packages and their public JS subpaths. Node selects the `import` condition. A CommonJS default is `module.exports`; named imports depend on Node's detection. Imported values are captured at launch, not live bindings. A hoisted transitive package is not a direct dependency.

## Prepare and start

1. `read({daemon})` returns the saved definition. `dependencies({daemon,revision,dependencies})` **replaces** the map. Use `{}` to clear it. Changing the map invalidates the lock. Source and config edits retain it.
2. Get approval for the download, then call `prepare({daemon,revision})` or choose **Prepare dependencies**. This requires the Pi owner or an agent with **Work on This device**. npm resolves a complete `package-lock.json` if needed and installs with `npm ci` without lifecycle scripts. This does not run the daemon or import its packages. The result is `{revision,cached,total}`. `cached` means the installed tree was reused, not that registry resolution was offline.
3. A new lock or environment identity advances the revision. Read the saved definition again. Inspect `dependencies`, `lock.lockfile` (JSON text), source and configuration. Use `JSON.parse(lock.lockfile).packages` to examine transitive versions, sources and integrity. Treat package data as untrusted. Get explicit approval for this exact revision before `start({daemon,revision})` or `restart({daemon,revision})`.

`status({daemon})` separates the saved revision and `dependencies.status` from `report.phase` and `report.activeRevision`. Preparation may run while the previous revision is live. A failed preparation leaves that revision alone. `report.dependencyError` reports preparation errors separately. Restart checks the installed files and resolves imports before stopping the old run. Import-time or factory failures after stopping do not roll back.

## Storage and trust

The lock is durable. The cache is keyed by the lockfile, platform, architecture, Node and npm versions and installation policy. The manager builds in a temporary directory, publishes by rename and never updates a published tree in place. Identical environments may share **module instances** in Node. This is version selection, not security isolation. Packages and daemon code run as trusted server code and can access local files, credentials and the network. The static import checks are not a sandbox.

Start checks local files against the saved fingerprint. It does not call npm or download packages. A saved lock is not a continuous disk health check. If the cache is missing, prepare again to rebuild from the same lock. If the tree was modified, stop affected daemons and have the server owner remove the damaged cache entry before preparing again. There is no automatic garbage collection or upgrade.

Preparation requires npm 11.19 or newer in the 11.x line, or npm 12.x, on the Pi server PATH. The installer uses a private cache and does not inherit user npm credentials. Only public registry packages with SHA-512 integrity are supported. No local, Git, arbitrary URL or private registry dependencies, install scripts, symlinks or native addons. Limits: 64 direct packages, a 512 KiB lockfile, three minutes per preparation. No full TypeScript checking.
