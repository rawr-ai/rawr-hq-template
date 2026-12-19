## Context

A standalone extension links through Oclif. Integrated topics also exchange
command sources with the host through the SDK. Under Bun's isolated linker
a difference in Core peers can resolve one SDK version at two locations.
The symbol identifying the command source then differs between modules and
discovery fails before execution.

## Goals / Non-Goals

Preserve existing generated extensions, create working new ones, and prove
installed command discovery. Keep native extension management and Bun's
install-script trust rules unchanged. The generator never migrates a user's
files or installs a package.

## Decisions

- Pin Core 5.1.18 in the host and participating topics. Keep Core optional in
  the SDK and accept the tested Core 4 and 5 ranges for authoring. Verify
  one runtime SDK resolution in an integrated consumer after aligning pins.
- Generate the new manifest and Bun README on absent paths. Compare existing
  bytes against the current output and only the prior outputs for that path
  and command. The two historical manifests use Core 4.13.3 with Node types
  24.13.3 or 24.19.5. Preserve the original README verbatim.
- Use independent fixtures for previous outputs. Compare complete generated
  files so a semver range, an extra field or a whitespace edit cannot silently
  pass as generated code.

## Risks / Trade-offs

An existing integrated consumer may need to pin Core, reinstall with Bun and
rebuild before adopting the host. Document these steps beside the CLI.
A partially generated directory can contain older and newer files. Validate
the full plan first and fill only missing paths. Roll back the host, topics
and SDK together if command discovery regresses.
