# Updating Habitat And Its Consumers

Habitat, Rawr, and Marketplace update independently from their own canonical
`main` branches. They share no Git synchronization workflow.

## Global CLI

Starting in `0.9.0`, run `habitat version check`. If it reports a newer stable
release, run the global CLI update command it prints. Earlier global installs
do not include `habitat version check`; update them first with:

```bash
bun add --global @habitat-ai/cli@latest --no-cache
```

`--no-cache` refreshes package metadata instead of reusing an aged Bun manifest
cache. See [Install Globally](apps/habitat/README.md#install-globally).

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
- `habitat agent plugins check|list|package|status|sync|test|vendors update` is
  operational for the curated agent-plugin lifecycle.
- No Rawr alias for either command surface is supported.

See [[docs/process/CROSS_REPO_WORKFLOWS]] for repository boundaries and
[[docs/process/GRAPHITE]] for Habitat stack operations.
