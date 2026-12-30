## Why

A passing check tells an author that the selected files satisfied a rule.
Grit can exit successfully after silently skipping a file. With two explicit
files on Habitat 0.43.0, a forbidden call produced a finding in UTF-8, passed
in UTF-16 or without read permission, and produced a finding again after
restoration. An ordinary Nx run then reused the incorrect success.

## What Changes

- Carry each file or directory choice from Catalog into the private rule
  evaluator without changing the order or spelling of Grit's arguments.
- Require every program to report every explicit file before Habitat accepts
  its result. Name a missing file in the existing evaluation error.
- Exercise the installed CLI and Nx policy targets with skipped files,
  ordinary findings and clean runs. Keep native directory discovery intact.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-check-cache-precision` requires evidence of the selected file
  coverage before a policy check can produce a reusable success.

## Impact

Catalog, the rule evaluation resource and its Grit provider share one private
request change. The public CLI, blueprint format and SDK author interfaces
stay the same. This fixes the verdict supplied to Nx. Changes to the breadth
of cache inputs remain separate under HAB-264.
