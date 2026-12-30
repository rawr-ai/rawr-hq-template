## Why

A managed service currently names its callable contract and constructs a
native client separately. Those choices can disagree even when TypeScript
accepts both, exposing an unintended procedure or bypassing a final guard.

## What Changes

- **BREAKING** Replace the authored managed contract and constructor with
  `sealService(definition, { view: router })` or an inline selection of
  final procedures at their original paths. The SDK constructs the client
  from the same private view.
- Let authors project ready dependencies, scope and config once per binding
  and capture validated invocation input synchronously when needed.
- Keep direct native clients, named service-owned ports and the private
  process binding protocol. Transports continue to own their public operations.
- Ship the successor service blueprint and a guarded migration for generated
  examples. Give custom services explicit conversion guidance.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `service-client-boundary` — Select each managed operation set once and
  preserve its authority and invocation semantics through execution.

## Impact

HAB-265 changes the SDK and CLI together for 0.43.0. It affects managed
service authors, service@11, generators, the Nx migration and installed
examples. Existing blueprint versions remain intact. Consumers keep their
typed calls and the runtime retains its existing service binding cache.

The 0.42.1 policy release supplies the installed checker with service@10
before Habitat selects it for its own services. That release keeps the
managed API and generator defaults unchanged.
