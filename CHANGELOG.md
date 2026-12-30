# Changelog

## [Unreleased]

- Check saved programs and unsaved drafts using TypeScript, the host SDK and prepared package declarations. Add Source diagnostics, the `check` tool and `local.daemons:check`. Drafting no longer requires stopping a run.
- Type the default heartbeat and examples via `pi-roam-daemons/scope`. TypeScript and Node declarations are now plugin production dependencies; refresh the plugin installation when upgrading.
- Declare exact public npm packages per daemon. Prepare and review a revision-bound lock separately from startup. Reuse local installations across compatible daemons without changing the plugin.
- Add the Dependencies tab, `dependencies` and `prepare` tools, and `local.daemons:dependencies`. Existing definitions migrate without packages or a revision bump.
- Add `scope.std.session.send` with explicit conversation targeting and `steer`, `followUp` and passive `ridealong` delivery ([#2](https://github.com/wangyuxinwhy/pi-roam-daemons/issues/2)). Passive delivery rejects rather than resuming retained inputs.
- Expose the programming guide and API reference through Pi's native docs and agent authoring tools.
- Allow the directed document watcher to choose a delivery mode. Omitting `mode` still requests a follow-up.

## [0.1.0]

- Create workspace-scoped TypeScript daemons with native Chord subscriptions, explicit start and stop, persistent state and revision-checked configuration.
- Inspect source, configuration, state and logs in the Pi Roam UI or use nine agent tools.
- Includes a heartbeat and document watcher examples, including a debounced diff sent to a specific conversation.
