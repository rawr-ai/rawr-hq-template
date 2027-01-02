# Runtime Harness Contracts

## Purpose

Own import-safe native harness contracts, selected Elysia, Effect MCP, Inngest,
local server, Bun web and Mac menu hosts, bounded owner-local health evidence and
idempotent stop mechanics.

## Scope

Applies to this private package-less `runtime-harnesses` Nx owner.

## Boundaries

- Direct private edges are definition, compiler and process-runtime only.
- Mount consumes adapter-lowered, process-runtime mount-ready payloads, never
  raw authoring graphs or compiler plans. Compiler references in contract tests
  prove that distinction; they do not authorize compiler-driven native mounting.
- Re-export the exact definition-owned launch identity. Do not reconstruct it.
- Required resources are read-only evidence. Health reports retain the exact
  mount identity and distinguish optional readiness from optional liveness.
- Runtime mounting owns StartedHarness and reverse cross-owner stop order;
  process-runtime owns process-resource release, and observation owns read models.
- The generic SDK harness face projects contract types only. The separate
  `runtime/harnesses/elysia` face delegates the cold descriptor factory and
  exact configuration/payload types; it loads no optional Elysia peer until
  mount. No live handle, Oclif loader or generic drain/controller is exported.
- The installed Mac menu consumes one lowered `desktop/menubar` model.
  Keep the TypeScript harness in `desktop/index.ts` and its sibling helpers.
  Put the shared Swift host and stock launcher in `desktop/macos/` and the
  native trial entry in `test/macos/Trial.swift`. The shell owns
  Retry and Quit before readiness. Enable Open only after startup and live
  destination verification. Borrowers may verify an existing owner but cannot
  stop it. Withdrawal ends this mount for the rest of the process lifetime.
- Native MCP mounts a single process-lowered catalogue through Effect's stdio
  or HTTP layer. Check each eligible HTTP request once, including discovery
  and session operations. Forward only the selected caller for that request.
  Stop and client abort cancel verification. When the listener belongs to
  the application, attach one handler. Leave authority checks, body limits
  and response framing with that host. Join service work for that request
  through EOF, failure or the first cancellation, including on detach.
  Handler lifetime tracking grants no identity. Keep stdout for protocol
  frames. The process owns invocation and provider lifetimes.
  The entrypoint owns stop on EOF. Deployment owns any external connector.
- Native Elysia serves process-lowered callbacks. Public APIs explicitly
  select one public-only OpenAPI document or suppress publication. Check
  ordinary HTTP before discovery or routing when selected. Keep socket
  admission separate and join both checks at stop. Elysia does not
  reconstruct plugins, run Effect programs or
  own providers/instrumentation globals. The original Request and signal reach
  native oRPC unchanged. Native stop(false) settles before process release;
  unawaited vendor onStop hooks own no asynchronous cleanup here.
  The web RPC companion uses that listener for one selected root module's
  read-only build. Reserve the internal namespace even with RPC deselected.
  Admit requests before dispatch and keep the browser loader cold.
- Native Inngest resolves the already provisioned native client and consumes
  private process-lowered function bundles. Serve and Connect own transport,
  not a second Effect runtime, provider, dispatcher, or replay interpreter.
  Functions use exact native IDs and explicit event/cron triggers. Native
  request settlement differs from authored orchestration Promise settlement:
  replay discovery may leave that Promise suspended. Qualification must cover
  finite native middleware/request lifetime and actually executing step bodies.
- Native Bun web loads selected route modules only during mount and delegates
  their default HTMLBundle and bound Request-to-Response routes to Bun's path map.
  Refuse duplicate exact paths before loading, otherwise preserve native matching.
  The qualified AOT entry lazily imports a TypeScript module with a static HTML
  import, and launches from its artifact root. No runtime bundler or cwd mutation.
  Graceful stop(false) closes transport; process invocation drain additionally
  retains asynchronous response cancellation cleanup before resource release.
- The local server host consumes process-lowered `server/local` records.
  Runtime mounting activates the driver after all selected mounts succeed.
  The driver awaits the active subscription, requests an initial pass and
  awaits each pass before taking another wake. The application owns the wake
  source, buffering and retry policy. A live subscription supplies liveness,
  and readiness also requires a successful pass. Stop awaits the driver and
  subscription cleanup before process-runtime releases resources.
- `createOwnerStop` shares one native owner's operation; it does not coordinate
  other owners. A no-op owner still supplies explicit stop; any no-op health
  evidence is not-applicable, never fabricated passing readiness.

## Validation

Run owner TypeScript, behavior and isolated cache proofs. The separately named
server and async acceptance targets execute the terminal SDK's composed Bun fixtures;
that assembly test creates no native-owner source dependency back into SDK.
The async fixture uses the pinned local native Dev Server, not simulated Inngest
protocol requests. Neither local receipt qualifies Cloud, collector persistence,
or ClickHouse queryability. Generic contract tests alone do not qualify these paths.

`acceptance:process-isolation` executes the SDK-owned driver after the SDK build
and is a prerequisite of the ordinary harness test target. It qualifies separately
built server and async children of one temporary complete app@2 using the packed
SDK and real native hosts. It also typechecks and runs the installed
local-trigger example, checks harness isolation in Bun's output and exercises a
shared feed with simultaneous local and MCP callers. Child IPC and explicit restart/failure controls are
test-only; they add no production supervisor, public lifecycle controller, or
native-owner dependency on SDK source.

On Apple silicon with a logged-in Mac desktop, run
`bunx nx run runtime-harnesses:acceptance:mac-menu` explicitly. It builds from
the packed SDK, moves the signed app to a private internal folder and exercises
a hidden test entry with one stable bundle ID. Keep the stock launcher, browser
and user data out of the trial. The installed CLI test checks for the shipped
Swift sources on every platform without launching an app. To repeat the Mac
or web trial after publication, set `HABITAT_ACCEPTANCE_REGISTRY_VERSION`
to this checkout's exact SDK version. Both targets install that release
instead of packing workspace output.

`acceptance:workflow-admission` qualifies server-only publication through actual
acquired native clients to the local Dev Server and independent native receivers.
It proves event acknowledgements and fan-out without selecting the target async
execution closure, plus native send settlement before client/resource release.
It does not qualify Cloud delivery, a product outbox, or exactly-once execution.
