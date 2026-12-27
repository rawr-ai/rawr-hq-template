## Why

[HAB-230](https://linear.app/mateic/issue/HAB-230) concerns a native application whose framework selects routes in multiple directories. The flat command declaration cannot name those modules alongside stylesheets and guidance. Authors need to review one private source set without publishing each feature or changing the application’s host.

## What Changes

- Let one qualified local structure scope name exact modules below the native application’s source directory. Keep direct-child structure constraints independent and preserve the current flat command.
- Verify that every listed module exists, every visible source in the tree belongs to the set and no nested project or package can borrow its ownership. Keep the existing import and package boundaries.
- Show authors the declaration, the resolved member list and how to verify a change through the ordinary workspace check. Keep the framework responsible for selecting routes, building assets and proving what ships.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` admits nested paths for private application source.

## Impact

The Catalog service admits the declaration and checks the current inventory. The CLI documents and tests the installed path. The result format, project graph, check scheduler, published SDK interface and runtime selection remain unchanged.
