## ADDED Requirements

### Requirement: Select a synchronous local server trigger

A `server/local` occurrence MUST declare one synchronous local handler with `defineServerLocalPlugin` on `@habitat-ai/sdk/plugins/server/local`. It MUST use ordinary service uses, resource requirements and server-role occurrence selection. Declaration, plan construction, adapter lowering and public imports MUST NOT subscribe or invoke a handler. The selected handler MUST have one execution identity bound to its owner, and its executable and subscription MUST stay out of portable plans. Malformed ownership, incompatible execution references and duplicate local drivers MUST fail before resource acquisition.

#### Scenario: A writer is selected without a network surface

- **WHEN** a process selects the local occurrence and its local harness alone
- **THEN** the process can reconcile with its selected service without any route, MCP catalogue, desktop role or workflow
- **AND** a sibling process excluding that occurrence never subscribes or invokes it

#### Scenario: An interactive caller has the same binding

- **WHEN** the local pass and interactive handler select the same construction identity under the server role
- **THEN** they share one service construction and its resource bindings
- **AND** each pass enters normal execution afresh with only its declared capabilities
- **AND** the service decides whether to authorize the invocation supplied by the handler

#### Scenario: A local handler would run twice

- **WHEN** two local integrations would mount the same occurrence or the execution reference belongs to another surface
- **THEN** startup refuses the selection before any provider acquisition or native mount
