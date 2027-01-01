# Updating Habitat and its consumers

**Updating an application?** Follow [Upgrade a workspace](docs/product/cli/upgrade-workspace.md)
with the CLI and SDK pinned together. For a [global installation](docs/product/cli/install-cli.md),
run `habitat version check` and use the Bun command it prints.

## Habitat repository

Update this checkout from its own `origin`, then install the locked dependencies.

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

See the [repository boundaries](docs/process/CROSS_REPO_WORKFLOWS.md),
[Graphite workflow](docs/process/GRAPHITE.md) and [command reference](docs/product/cli/cli-commands.md).
