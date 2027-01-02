# Open a local web app from the Mac menu bar

On a Mac with Apple silicon and macOS 14 or later, users can launch your
app from Finder and choose **Open** in the menu bar to visit the local
page in their browser.

## Select the installed launcher

Use `await runMacMenu(entry, options)` in your installed helper. It adds
the menu, uses the same startup path as `startApp`, verifies the local page
and handles shutdown. Keep `startApp` in your other entry files.

Start with the [built web app example](http-services.md#serve-a-built-web-app-and-internal-rpc-on-one-port).
For a web-only app, save this as `installed.ts` beside your `board` browser
module. Use `createWebRpcHarness` on `127.0.0.1` and keep `rpcBase` to reserve
the internal paths even without a server plugin. Resolve `web.directory`
and `sources.appRoot` from the bundle so the app can move.

```ts
import { fileURLToPath } from "node:url";
import { defineApp, defineEntrypoint, defineProcessCatalog, type StartAppOptions } from "@habitat-ai/sdk/app";
import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";
import { macMenuResources, runMacMenu } from "@habitat-ai/sdk/runtime/harnesses/desktop";
import { createWebRpcHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";

const resources = macMenuResources();
const board = defineWebAppPlugin.factory()({
  capability: "board",
  routes: [{ id: "home", path: "/", module: () => import("./board") }],
})();
const http = createWebRpcHarness({
  id: "local", hostname: "127.0.0.1", port: 0, rpcBase: "/internal",
  web: { plugin: board, directory: new URL("web/", resources) },
});
const app = defineApp({ id: "board", plugins: [board] });
const { main } = defineProcessCatalog({ main: { id: "main", roles: ["web"] } });
const entry = defineEntrypoint({
  id: "local", app, process: main,
  profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id] }),
  identity: { app: app.id, process: main.id, entrypoint: "local", deployment: "local", source: "board" },
});
const options: StartAppOptions = {
  sources: { appRoot: fileURLToPath(resources) },
  integrations: [{ surface: "web/app", harness: http }],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
};
await runMacMenu(entry, options);
```

At launch and on each **Open**, the helper sends `GET /` with
`Accept: text/html` and no browser session. If `admitHttp` denies it, the
listener redirects it or the HTML differs from the prepared index, the
menu withholds the address. Keep private content behind authenticated
requests.

With `port: 0`, each start can get a different address. If pending browser
work needs the same origin after a restart, configure a fixed unprivileged
port. A second launch checks the same process, service and provider
selections, listener bindings, port and RPC base before it can reuse the
existing app. This check uses declared identities. It never reads settings
from the running process.

If your app needs another check after that request, pass a third argument
of type `(origin: URL, signal: AbortSignal) => Promise<void>`. It runs at
launch and on each later address check. Keep it read-only, respect the
signal and reject to refuse access. Never start the app from the check.

## Share the listener with internal RPC

For the HTTP example with the authenticated `api` plugin, keep
`plugins: [board, api]`, `roles: ["web", "server"]` and `rpcBase: api.routeBase`.
Use the same `http` object twice in `options.integrations` and list
`http.id` once in the profile. Both surfaces then use one listener.

```ts
[
  { surface: "web/app", harness: http },
  { surface: "server/internal", harness: http },
]
```

If the menu cannot start, check that the
process selects the web plugin and exactly one harness owns `web/app`.
An empty `pluginIdentities` list selects no plugins.

## Build the app

Build on Apple silicon with Bun 1.5 and the Swift compiler installed.
Save this as `package.ts` beside `installed.ts`. Put your built
`index.html` and `assets/` in `browser/`. Include only regular files
and directories. The packager copies the whole directory.

```ts
import { packageMacMenu } from "@habitat-ai/sdk/runtime/harnesses/desktop";

await packageMacMenu({
  id: "com.example.board",
  name: "Board",
  release: "1.0.0",
  output: "Board.app",
  entry: "installed.ts",
  web: "browser",
});
```

Choose your own reverse-DNS bundle ID and change the three-part numeric
`release` for each replacement build. Run `bun package.ts` from this
directory. Paths resolve from the working directory and the output
`.app` must not already exist.

The packager compiles the helper into `Contents/MacOS/Hosted`, copies the
browser build to `Contents/Resources/web/` and signs the app for local use.

## Add native controls

For custom native controls, pass your own Swift entry file as `main`.
See `dist/macos/Launcher.swift` and `MenuBar.swift` in the installed SDK.
Call `withVerifiedURL` for each handoff, including after a dialog. A saved
address can belong to a previous start.

To show your own controls on Option-reopen, set the callback on your
`HabitatMenuBar` before calling `host.run()`. Returning `true` handles the
reopen. Returning `false` lets the menu verify and open the page.

```swift
host.onReopen = {
    guard NSEvent.modifierFlags.contains(.option) else { return false }
    showControls()
    return true
}
```

For a setting that requires a restart, take the generation before the
confirmation dialog. Run this from a throwing, asynchronous main-actor
action. Your app supplies `confirm` and `apply`.

```swift
let generation = host.generation
guard let choice = confirm() else { return }
if try await host.changeWhileStopped(generation: generation, {
    try await apply(choice)
}) {
    host.start()
}
```

The menu waits for its owner to exit cleanly and reserves the app during
the change. A borrowed instance, a stale confirmation or another owner
cannot run the callback. Quit cancels a pending change or waits for one
already running. The action receives any error thrown by `apply`. Restart
is explicit. **Retry** never repeats a change.

You can also offer a repair when `host.canRecover` is true after a failed
start. Construct the entry and options without reading settings that can
fail. Validate those settings in provider acquisition so the helper has
already reserved the app when it reports the failure.

## Check the installed app

Give each app one stable bundle ID. Move the complete `Board.app` to a
local folder such as `~/Applications` before launching it. Launching test
copies from a removable drive under different IDs can prompt for drive
access once per identity.

The helper reserves standard output for the menu protocol. Send diagnostic
messages to standard error. Habitat routes its managed Effect logs there.

1. Launch the app in Finder. **Open** stays disabled until startup finishes
   and the helper verifies the local page. Choose **Open** and check that
   the browser loads the bundled page.
2. If you start a separate instance, choose **Open** in its menu. It
   checks the running app again before opening the page. Quit the second
   instance and refresh the page. The original app should still serve it.
3. Quit the original app. The menu stops offering its address before
   the listener finishes draining accepted requests.

If startup fails or the menu loses contact with the app, choose **Retry**
to check again or **Quit** to close the menu. **Open** never starts a
replacement server.
