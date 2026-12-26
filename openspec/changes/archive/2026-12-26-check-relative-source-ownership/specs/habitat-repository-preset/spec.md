## ADDED Requirements

### Requirement: An internal source edit can invalidate a reviewed production entry

The installed standalone full check and ordinary workspace check SHALL apply the same relative reference decision even when the owner, package metadata and reviewed policy have not changed. Discovery and focused checks SHALL remain available without this observation.

#### Scenario: A warm project changes one implementation file

- **WHEN** both checks passed before an internal file began importing a test fixture
- **THEN** both checks identify the offending reference without an ownership or graph change
- **AND** repairing the reference permits both checks to pass without a cache reset
