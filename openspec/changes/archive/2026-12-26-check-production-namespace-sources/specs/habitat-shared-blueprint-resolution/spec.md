## ADDED Requirements

### Requirement: Source occupying a production location requires a selected project

An unfiltered check SHALL identify live Git-visible JavaScript and TypeScript modules included in catalog discovery at or beneath the production locations in the selected pack. Existing directory exclusions apply even to tracked outputs. The check SHALL report a missing owner even without a caller, a project file or a package manifest. It SHALL name the source, expected kind and remedy, retain existing independent selection failures and use the shared inventory. It MUST NOT activate a project or treat local rule coverage as a production owner.

#### Scenario: A project disappears before its last source file

- **WHEN** a file remains under an app location with no project selection
- **THEN** both the standalone and ordinary workspace checks identify the file and the missing app
- **AND** restoring the app and moving its source back under that selection clears the finding

#### Scenario: Alternative anchors for one kind

- **WHEN** one selected service owns private nested code and another selected service occupies a namespace
- **THEN** placement accepts both
- **AND** an unselected sibling in the namespace cannot use the other service's selection

#### Scenario: A surviving project file groups only compatible repairs

- **WHEN** one missing service retains a project file and has source and tests
- **THEN** the check reports one missing service
- **AND** a project file at a namespace with a selected child cannot combine the findings for two missing siblings

#### Scenario: Distinct kinds at different depths

- **WHEN** a module occupies a specific SDK location inside a broader package location
- **THEN** the package selection alone cannot supply the SDK selection

#### Scenario: Support, navigation and empty directories

- **WHEN** tooling outside the pack's production locations, author guidance and empty directory markers remain without production selections
- **THEN** the full check requires no synthetic applications
