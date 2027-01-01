## ADDED Requirements

### Requirement: A selected root module can share one listener with internal RPC

The cold `@habitat-ai/sdk/runtime/harnesses/elysia` companion MUST expose
`createWebRpcHarness` for one `web/app` root module and optional
`server/internal` records. It MUST use the existing adapters and mount the
same descriptor once for its registered surfaces. It MUST NOT enable public
API publication or WebSockets, widen `createElysiaHarness` to accept web
registrations or change the standalone Bun web host's module contract.

Cold configuration MUST capture the intended projection and deployment
without reading files, invoking a module loader or starting a listener.
Before binding, the host MUST check the web role and surface, capability and
instance, sole module route ID and root path, preserved loader identity and
route reference owner against the corresponding lowered record. It MUST
reject missing, ambiguous, mismatched or unsupported selections and an
unreadable entry. It MUST NOT invoke the browser loader or use the deployment
directory as evidence of selection.

#### Scenario: Two independent clients reach one process

- **WHEN** the application registers the same descriptor for the selected web and internal surfaces
- **THEN** a browser can load the build and a separate client can invoke the selected procedure at the same bound address
- **AND** mount reports one listener and the browser loader remains uncalled on the server

#### Scenario: A directory exists without the intended selection

- **WHEN** the web record is absent, has a different instance, reuses the loader under another owner, substitutes a loader at the same path or includes another route
- **THEN** the host refuses before binding or notifying the address observer
- **AND** a web Effect in place of the module also fails before bind

### Requirement: The internal namespace remains exclusive across profile changes

The host MUST determine ownership from `new URL(request.url).pathname` on
the native Request. It MUST reserve `rpcBase` and its slash descendants for
every method. The native server can normalize dot segments before admission.
It MUST check every selected internal base against that reservation and
retain native route conflict checks. It MUST refuse conflicting ownership
among the RPC namespace, entry aliases, asset namespace and additional
navigation paths before binding. Removing the internal registration MUST
leave the reservation intact without selecting or constructing procedures.

Configured HTTP admission MUST precede dispatch once per ordinary request,
including web requests and misses. Refusals MUST remain terminal. Within
the reserved namespace the host MUST preserve standalone internal dispatch
with the original Request, native context, response and cancellation.
An unmatched procedure MUST terminate as a miss. Method and content
negotiation MUST NOT turn an RPC result into a web response.

#### Scenario: The native server normalizes the request path

- **WHEN** the configured base is `/rpc` and the native Request presents `/maps/../rpc/read` as `/rpc/read`
- **THEN** the reservation applies to `/rpc/read`
- **AND** a request already normalized to `/index.html` follows entry rules
- **AND** encoded paths still visible as `/%72pc` or `/rpc%2fread` receive no document

#### Scenario: A route changes while the profile is edited

- **WHEN** the reserved base is `/rpc` and an application declares navigation to `/rpc/help`
- **THEN** the host refuses before bind with RPC selected or deselected
- **AND** a selected internal base changed to `/commands` without updating the reservation also fails
- **AND** disjoint native procedures at the same reserved base may coexist

#### Scenario: RPC is deselected

- **WHEN** the host retains `/rpc` and receives admitted HTML requests for `/rpc`, `/rpc/` and `/rpc/unknown` without internal records
- **THEN** each returns 404 without serving the document or invoking a service
- **AND** a separately declared navigation to `/rpcx` still works

#### Scenario: Native outcomes survive web selection

- **WHEN** identical clients exercise success, wrong method, malformed input, unknown procedure, refusal and typed failure against standalone and shared hosts
- **THEN** the status, application headers, response bytes, verification counts and service calls agree for each case
- **AND** accepting HTML cannot recover a miss or refusal as a successful document
- **AND** refusing a document or asset request also ends dispatch after one admission decision

### Requirement: Built web publication is bounded by the entry and public assets

The host MUST support GET and HEAD for the entry at `/` and `/index.html`
and for published assets. HEAD MUST omit the body. The host MUST apply a
supplied `web.transformIndex` to the deployed `index.html` once during
preparation and serve the document with private, no-store caching without
changing the deployed files. Additional document navigation MUST require
an exact `web.navigation` grant and a GET or HEAD explicitly accepting HTML. Other
methods MUST NOT serve files or fall back to a document.

The host MUST treat the build directory as read-only and serve public assets
under `/assets/` with their bytes and usable media types. It MUST exclude
source maps, dot paths, symbolic links and incidental deployment files.
A missing asset MUST return 404 even if the client accepts HTML.

#### Scenario: A portable build is relocated

- **WHEN** an installed application serves a relocated build with a document transform and `/maps/draft` as an additional navigation
- **THEN** the entry, alias and refreshed navigation return the same marked document with private, no-store caching
- **AND** a browser loads its imports, lazy chunk, style and font and receives a module worker reply
- **AND** the build on disk remains unchanged and independently usable

#### Scenario: A client inspects an entry or asset

- **WHEN** an admitted client sends HEAD to the entry alias, a declared navigation accepting HTML or a published script
- **THEN** it receives the corresponding GET status, media type and caching policy without a body

#### Scenario: Navigation cannot claim an asset

- **WHEN** an admitted client requests a worker removed after mount, a source map, a dot path, a symbolic link or an incidental deployment file with HTML accepted
- **THEN** the response is 404 with no document or private bytes
- **AND** a JSON-only request or POST to an additional navigation gets no document
- **AND** declaring a navigation under `/assets/` fails before bind

### Requirement: The shared listener has one rollback and drain

Both surfaces MUST share Elysia's existing exclusive bind, address observer,
health reporting and single graceful stop. A failed mount MUST finish its
native cleanup before rejection. Stop MUST close intake and join pending
admission, admitted work and native cleanup. Process resources MUST remain
available through invocation and response cleanup, including cancellation.
A deadline MUST NOT authorize early release or a second stop operation.

#### Scenario: Preparation fails

- **WHEN** the entry is missing or its transformation fails
- **THEN** the host fails before binding or announcing an address

#### Scenario: Startup fails after bind

- **WHEN** the observer rejects after bind
- **THEN** rollback drains the listener before reporting the original failure and the port can be reused

#### Scenario: Another mount fails after handoff

- **WHEN** a later harness fails after the shared listener returned its handle
- **THEN** runtime mounting stops that handle once in reverse mount order before releasing providers

#### Scenario: A blocked stream and web request share the lifetime

- **WHEN** a client cancels an RPC stream after one event with the next read pending and concurrent stops begin with web work outstanding
- **THEN** the stream receives cancellation, new intake closes and health cannot return to passing
- **AND** the stops share one native drain and provider release waits for both surfaces' cleanup
- **AND** after settlement the address can be bound again
