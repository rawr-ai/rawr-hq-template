# Updating Habitat And Its Consumers

Habitat, Rawr, and Marketplace update independently from their own canonical
`main` branches. They share no Git synchronization workflow.

## Global CLI

Bun is the only package manager for Habitat; npm serves as the public registry
only. Update a globally installed Habitat CLI with:

```bash
bun add --global @habitat-ai/cli@latest
```

Confirm the updated release from a fresh shell with `habitat --version`, or
check whether a newer stable release exists with `habitat version check`. See
[`apps/habitat/README.md`](apps/habitat/README.md) for prerequisites and SSH
`PATH` setup.

## Habitat Repository

Update this checkout from its own `origin`, then use the locked Bun/Nx
foundation:

```bash
gt sync --no-restack
bun install --frozen-lockfile
bunx nx show projects
```

Use Graphite for branch and stack changes. Before pushing, run `bun run check`;
the remote Repository Ratchet is merge authority.

## Public Interface Changes

1. Change the Habitat owner and its focused proof.
2. Release only the fixed `@habitat-ai/sdk` and `@habitat-ai/cli` Nx group.
3. Record registry integrity and provenance in the owning release receipt.
4. Let each consumer use native `nx migrate` and Bun install against that exact
   release.
5. Validate consumer behavior in its own repository and review process.

Do not introduce a checkout link, source fallback, private package cohort,
custom installer, or cross-repository Git ancestry.

## Command Surfaces

- `habitat plugins ...` is operational for external Oclif extensions.
- `habitat agent plugins check|package|status|sync|test|vendors update` is
  operational for the curated agent-plugin lifecycle.
- No Rawr alias for either command surface is supported.

See [[docs/process/CROSS_REPO_WORKFLOWS]] for repository boundaries and
[[docs/process/GRAPHITE]] for Habitat stack operations.
