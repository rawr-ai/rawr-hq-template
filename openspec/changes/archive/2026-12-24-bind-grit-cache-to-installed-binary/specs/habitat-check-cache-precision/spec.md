## ADDED Requirements

### Requirement: Grit results follow the installed executable
A cacheable rule that uses Grit and its owner check SHALL include the current
host platform, architecture and verified executable identity in their cache
inputs. If that identity cannot be established, the check SHALL execute afresh
and retain its normal provider diagnostics. Structure-only targets SHALL
remain independent of Grit.

#### Scenario: Installed executable becomes unusable
- **GIVEN** cached successes for an owner and its focused Grit rule
- **WHEN** the executable disappears, loses execute permission or is replaced
  with different bytes at the same path
- **THEN** neither target reuses its previous success
- **AND** an attempted evaluation reports the installation failure

#### Scenario: A failed observation cannot become a reusable success
- **GIVEN** an observation failed while the underlying evaluation succeeded
- **WHEN** a later observation fails again
- **THEN** Nx executes the selected check again even if the command output
  of the failed observation was identical

#### Scenario: An equivalent installation is restored
- **WHEN** the same verified executable is restored on the same platform and
  architecture and all other inputs are unchanged
- **THEN** the healthy cache identity is the same as before the loss

#### Scenario: Only the structure target is selected
- **WHEN** an owner or focused check has no Grit rules
- **THEN** it has no Grit observation input
