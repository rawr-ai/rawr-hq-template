## ADDED Requirements

### Requirement: Select one stock desktop menu for an installed web process

The SDK SHALL compose the stock `desktop/menubar` Open model with a selected
web process without modifying the original entry. It MUST admit exactly one
menu driver and one compatible web owner before provider acquisition. The
compiled model MUST carry no business execution references.

#### Scenario: A desktop sibling remains excluded

- **GIVEN** a web-only process in an app that also declares a desktop background task
- **WHEN** the installed entry selects the stock menu
- **THEN** the selected web plugin and menu are mounted without selecting the background task
- **AND** starting the original entry still selects only the original web surface

#### Scenario: The existing web listener also serves internal RPC

- **WHEN** a single listener descriptor handles web and internal RPC on the installed process
- **THEN** the process uses that listener once and retains both original selections

#### Scenario: Admission cannot repair invalid choices

- **WHEN** the author supplies an invalid original selection, an empty plugin list, a duplicate menu or an ambiguous web owner
- **THEN** startup fails before acquiring providers or mounting any native driver
