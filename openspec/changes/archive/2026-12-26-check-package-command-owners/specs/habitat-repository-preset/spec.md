## ADDED Requirements

### Requirement: Ordinary checks observe direct package commands

The installed CLI and ordinary Nx check SHALL report the same direct command ownership failures through the existing placement decision without an additional scheduler or source inventory request.

#### Scenario: Only the registering manifest changes

- **WHEN** all project checks pass and a root package adds a command pointing to a repository tool
- **THEN** the unfiltered CLI and ordinary Nx check reject that target even with a warm cache
- **AND** restoring the declaration to a selected app launcher repairs the check

#### Scenario: The command file alone disappears

- **WHEN** a valid command file is removed while its registration remains
- **THEN** both checks report the absent target on a clean or warm run
