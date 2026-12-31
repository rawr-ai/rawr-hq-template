## ADDED Requirements

### Requirement: The full check detects source missing from Nx

The ordinary workspace check SHALL identify the reviewed owner and path
when a live, Git-visible JavaScript or TypeScript module subject to
boundary checks is absent from that project's Nx file map. The check
MUST obtain source evidence independently of the tasks in the graph.
Use the closest actual project and its approved identity. A parent’s
approval alone cannot make a nested project a reviewed owner.

#### Scenario: The last source disappears from the map

- **WHEN** an ignore hides a tracked provider module and Nx drops the provider's boundary task
- **THEN** the full check names the provider, the file and how to restore coverage

#### Scenario: A sibling keeps the task alive

- **WHEN** an ignored tracked test changes but another visible file still gives the owner a successful cached check
- **THEN** full verification fails even if the scheduled tasks succeeded
- **AND** restoring visibility permits the normal rule to check that test

#### Scenario: Staging changes membership without changing the file

- **WHEN** a developer force-stages a regular source file that was ignored and absent from Nx
- **THEN** the next full check detects the missing input without a cache reset
- **AND** removing that file from the working tree leaves no live source to report for that path

#### Scenario: Git sees a new test before it is staged

- **WHEN** a developer creates a test or declaration in a reviewed project and only Nx ignores it
- **THEN** full verification reports the path even before the developer stages it
- **AND** the developer can restore coverage without changing policy approval

#### Scenario: A tracked link becomes ordinary source

- **WHEN** Git still records a link that the developer replaced with a regular module or a directory containing a Git-visible module
- **THEN** the verifier detects the missing module in the reviewed project
- **AND** the verifier stops at a live symbolic link when inspecting a missing path

#### Scenario: A consumer reads the catalog

- **WHEN** a consumer requests discovery or prints a placement report
- **THEN** verification does not add a source listing to the command output or approved policy
