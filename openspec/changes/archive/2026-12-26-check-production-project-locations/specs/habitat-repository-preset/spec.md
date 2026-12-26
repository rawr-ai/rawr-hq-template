## ADDED Requirements

### Requirement: The workspace verifier checks current production locations

The existing uncached verifier SHALL request the same production placement decision as the unfiltered CLI from its current catalog resolution. It SHALL do so once per complete workspace check, independently of cached rule results. Missing owners and disconnected checks MUST remain independently detectable. Project discovery and each focused policy evaluation SHALL NOT repeat a full placement check.

#### Scenario: A cached workspace gains an unselected provider

- **WHEN** a user adds a provider directory with source and no selection after a successful workspace check
- **THEN** the next ordinary check fails at that provider with the required kind and remedy
- **AND** the installed pre-push hook gives the same verdict without a nested scheduler

#### Scenario: The location is repaired

- **WHEN** the user restores the authorized state and reruns the check
- **THEN** it succeeds without clearing caches or changing an unrelated approval
