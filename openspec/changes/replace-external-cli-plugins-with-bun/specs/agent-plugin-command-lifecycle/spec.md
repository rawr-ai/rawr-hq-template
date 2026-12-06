## MODIFIED Requirements

### Requirement: Curated lifecycle has one exact qualified command ontology

The private `@habitat-ai/plugin-agent-plugins` topic MUST expose curated
lifecycle only as `habitat agent plugins check`,
`habitat agent plugins package`, `habitat agent plugins status`,
`habitat agent plugins sync`, `habitat agent plugins test`, and
`habitat agent plugins vendors update`. Every command and nested topic MUST be
a declared first-party command of that topic. `habitat agent plugins create`,
bare `habitat plugins`, every `rawr`-qualified route, every other lifecycle
command, and any alias or forwarding route MUST NOT expose curated lifecycle
behavior.

#### Scenario: Discovery separates external and curated plugins

- **WHEN** command, topic, alias, hidden-alias, help, and manifest discovery are
  enumerated
- **THEN** exactly those six commands appear below `habitat agent plugins`
  through `@habitat-ai/plugin-agent-plugins`
- **AND** bare `habitat plugins` is distributed by `@habitat-ai/cli` through its
  app-private native external-extension surface, contains no curated lifecycle
  behavior, and every curated create, Rawr-qualified, retired, and
  curated-lifecycle alias route is absent everywhere
