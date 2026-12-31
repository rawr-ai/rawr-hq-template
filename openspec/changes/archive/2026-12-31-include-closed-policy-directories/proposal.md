## Why

A local rule can close a directory in another project while its selector
names only TypeScript. Adding a Markdown file there passed the affected
command on 0.43.4. The full check and forced rule both rejected the child.
An unrelated rule with a wider input can hide the omission.

## What Changes

- Derive literal closed directory paths from the scopes Catalog already
  admits. Include each path in the rule's Nx inputs and the owner's union.
- Preserve authored selectors, including ones outside the closed directory.
- Verify the installed preset against a new child, an unrelated edit and a
  named input that could otherwise redirect an independent selector.

## Capabilities

### Modified Capabilities

- `habitat-check-cache-precision` — a change visible to Nx under a literal
  closed directory reaches its local structure rule and owner.

## Impact

Authors keep their rules, selectors and approved policy. The CLI can
select a check that older versions skipped. The change affects local
structure inputs. Blueprint bindings, Grit acquisition, full approval
and the distinction between Git and Nx visibility remain in force.
