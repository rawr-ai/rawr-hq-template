## Why

A service currently has to publish its internal oRPC contract to pass the
service blueprint. A second path exposes the same object on a managed service.
Consumers can then inherit new request fields without reviewing them, omit
whole-object constraints when copying properties, or make saved records
unreadable when another owner changes a result. A typed call needs none of
those permissions.

## What Changes

- **BREAKING** Keep aggregate contracts, module schemas and routers inside
  services. Replace public contract inference with inference from callable
  clients. Preserve the complete executable relationship during selection.
- Ship a successor service blueprint and matching generators. Migrate
  first-party services and callers together. Keep previously released
  blueprint packets intact.
- Preserve validation of untrusted command results without exposing a
  general-purpose service schema. Document service, transport and shared value
  ownership with a migration example.

## Capabilities

### New Capabilities

- `service-client-boundary` defines the public calling surface and how the
  blueprint and generators teach and check it.

### Modified Capabilities

- `app-runtime-realization` keeps the executable service contract private
  while preserving construction and invocation.
- `agent-plugin-lifecycle-service-topology` removes permission to expose
  the lifecycle aggregate contract.

## Impact

The SDK, CLI, generated service and topic examples, Catalog, Dev and Agent
Plugin Lifecycle change together. Consumers must upgrade authoring law and
migrate imports. Transport clients retain their own public contracts.
Application-specific record formats and routes stay downstream.
