import { createHash, randomUUID } from "node:crypto";
import {
  MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES,
  MAX_NATIVE_PROVIDER_PLUGIN_FILES,
  type NativeAgentProviderFailure,
  type NativeAgentProviderOperation,
  type NativeProviderCommandPhase,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect, type PlatformError } from "effect";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import {
  type EffectPlatformNodeProviderKernel,
  HOST_MCP_LEDGER_FILENAME,
} from "#native-agent-provider-effect-platform-node";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/** Provider-owned ledger filename stored under `<geminiRoot>/config/` outside installed plugins. */
export const PLUGIN_LEDGER_FILENAME = ".habitat-plugin-ledger.json";
const MAX_PLUGIN_LEDGER_BYTES = 2 * 1_024 * 1_024;

/** Canonical lowercase plugin identifier required for Habitat-managed Antigravity installs. */
export const CanonicalPluginNameSchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9._-]*$",
  maxLength: 128,
});

const MarketplaceNameSchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9_-]*$",
  maxLength: 128,
});

const Sha256HexSchema = Type.String({
  pattern: "^[0-9a-f]{64}$",
});

const PluginLedgerEntrySchema = Type.Object(
  {
    name: CanonicalPluginNameSchema,
    marketplaceIdentity: MarketplaceNameSchema,
    installedTreeSha256: Sha256HexSchema,
    acceptedTreeSha256s: Type.Optional(Type.Array(Sha256HexSchema, { minItems: 1, maxItems: 2 })),
  },
  { additionalProperties: false }
);

const PluginLedgerSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    plugins: Type.Array(PluginLedgerEntrySchema, { maxItems: 4_096 }),
  },
  { additionalProperties: false }
);

/** Normalized ledger record tracking Habitat-installed whole-tree digests for one plugin name. */
export interface PluginLedgerEntry {
  readonly name: string;
  readonly marketplaceIdentity: string;
  readonly installedTreeSha256: string;
  readonly acceptedTreeSha256s: readonly string[];
}

/**
 * Checks whether a live plugin directory digest matches an entry recorded in the Habitat ledger.
 */
export function isLedgerAcceptedDigest(
  entry: PluginLedgerEntry | undefined,
  liveTreeSha256: string | null
): entry is PluginLedgerEntry {
  return (
    entry !== undefined &&
    liveTreeSha256 !== null &&
    entry.acceptedTreeSha256s.includes(liveTreeSha256)
  );
}

/**
 * Computes the canonical whole-tree SHA-256 over projected Antigravity bundle entries.
 */
export function computeProjectedEntriesTreeSha256(
  entries: readonly Readonly<{ path: string; mode: 0o644 | 0o755; bytes: Uint8Array }>[]
): string {
  const sorted = [...entries].sort((left, right) => compareText(left.path, right.path));
  const hash = createHash("sha256");
  for (const entry of sorted) {
    const modeText = entry.mode === 0o755 ? "0755" : "0644";
    const fileSha256 = createHash("sha256").update(entry.bytes).digest("hex");
    hash.update(`${entry.path}\u0000${modeText}\u0000${fileSha256}\n`);
  }
  return hash.digest("hex");
}

/**
 * Computes the canonical whole-tree SHA-256 over all regular files in a plugin directory,
 * skipping any top-level `.in_use` runtime directory created by the Antigravity desktop app.
 */
export function computeDirectoryTreeSha256(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  containmentRoot: string,
  pluginRoot: string,
  phase: NativeProviderCommandPhase
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (!isContained(kernel.paths, containmentRoot, pluginRoot)) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          phase,
          "Plugin directory escaped its containment root",
          pluginRoot
        )
      );
    }
    const verifiedRoot = yield* kernel
      .requireLocalDirectory(operation, pluginRoot)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: phase })));

    const collected: {
      readonly path: string;
      readonly mode: "0644" | "0755";
      readonly fileSha256: string;
    }[] = [];

    const visit = (
      currentDir: string,
      prefix: string
    ): Effect.Effect<void, NativeAgentProviderFailure> =>
      Effect.gen(function* () {
        const names = yield* kernel.fs
          .readDirectory(currentDir)
          .pipe(mapLedgerFs(operation, currentDir, phase));
        for (const name of [...names].sort(compareText)) {
          if (prefix === "" && name === ".in_use") continue;
          const candidate = kernel.paths.join(currentDir, name);
          const resolved = yield* kernel.fs
            .realPath(candidate)
            .pipe(mapLedgerFs(operation, candidate, phase));
          if (resolved !== candidate) {
            return yield* Effect.fail(
              ledgerFailure(operation, "Aliased", phase, "Plugin tree entry is aliased", candidate)
            );
          }
          const stat = yield* kernel.fs
            .stat(candidate)
            .pipe(mapLedgerFs(operation, candidate, phase));
          const relativePath = prefix === "" ? name : `${prefix}/${name}`;
          if (stat.type === "Directory") {
            yield* visit(candidate, relativePath);
            continue;
          }
          if (stat.type !== "File") {
            return yield* Effect.fail(
              ledgerFailure(
                operation,
                "UnsupportedEntry",
                phase,
                "Plugin tree entry must be a regular file or directory",
                candidate
              )
            );
          }
          if (collected.length >= MAX_NATIVE_PROVIDER_PLUGIN_FILES) {
            return yield* Effect.fail(
              ledgerFailure(
                operation,
                "LimitExceeded",
                phase,
                "Plugin tree file count exceeds the provider bound",
                verifiedRoot
              )
            );
          }
          const size = Number(stat.size);
          if (
            !Number.isSafeInteger(size) ||
            size < 0 ||
            size > MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES
          ) {
            return yield* Effect.fail(
              ledgerFailure(
                operation,
                "LimitExceeded",
                phase,
                "Plugin tree file exceeds the provider byte bound",
                candidate
              )
            );
          }
          const bytes = yield* kernel.fs
            .readFile(candidate)
            .pipe(mapLedgerFs(operation, candidate, phase));
          const mode: "0644" | "0755" = (Number(stat.mode) & 0o111) !== 0 ? "0755" : "0644";
          const fileSha256 = createHash("sha256").update(bytes).digest("hex");
          collected.push(Object.freeze({ path: relativePath, mode, fileSha256 }));
        }
      });

    yield* visit(verifiedRoot, "");
    collected.sort((left, right) => compareText(left.path, right.path));

    const hash = createHash("sha256");
    for (const item of collected) {
      hash.update(`${item.path}\u0000${item.mode}\u0000${item.fileSha256}\n`);
    }
    return hash.digest("hex");
  });
}

/**
 * Computes the whole-tree SHA-256 for a ledger-known installed plugin directory.
 *
 * Missing, aliased, or non-directory roots return `null` so inventory treats the slot as
 * unmanaged, while `FilesystemFailed` (such as `EACCES`) and `LimitExceeded` propagate as
 * typed provider failures rather than misclassifying I/O errors as foreign collisions.
 */
export function readLedgerKnownPluginTreeSha256(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  pluginRootCandidate: string | null,
  phase: NativeProviderCommandPhase
): Effect.Effect<string | null, NativeAgentProviderFailure> {
  if (
    pluginRootCandidate === null ||
    !isContained(kernel.paths, kernel.home, pluginRootCandidate)
  ) {
    return Effect.succeed(null);
  }
  return computeDirectoryTreeSha256(
    kernel,
    operation,
    kernel.home,
    pluginRootCandidate,
    phase
  ).pipe(
    Effect.catchIf(
      (error) =>
        error.reason === "Missing" ||
        error.reason === "Aliased" ||
        error.reason === "UnsupportedEntry",
      () => Effect.succeed(null)
    )
  );
}

/**
 * Reads and validates `<geminiRoot>/config/.habitat-plugin-ledger.json`.
 */
export function readPluginLedger(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  phase: NativeProviderCommandPhase
): Effect.Effect<readonly PluginLedgerEntry[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const ledgerPath = kernel.paths.join(kernel.geminiRoot, "config", PLUGIN_LEDGER_FILENAME);
    const exists = yield* kernel.fs
      .exists(ledgerPath)
      .pipe(mapLedgerFs(operation, ledgerPath, phase));
    if (!exists) return Object.freeze([]);

    if (!isContained(kernel.paths, kernel.home, ledgerPath)) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          phase,
          "Antigravity plugin ledger escaped the explicit provider home",
          ledgerPath
        )
      );
    }
    const resolved = yield* kernel.fs
      .realPath(ledgerPath)
      .pipe(mapLedgerFs(operation, ledgerPath, phase));
    if (resolved !== ledgerPath) {
      return yield* Effect.fail(
        ledgerFailure(operation, "Aliased", phase, "Plugin ledger path is aliased", ledgerPath)
      );
    }
    const stat = yield* kernel.fs.stat(ledgerPath).pipe(mapLedgerFs(operation, ledgerPath, phase));
    if (stat.type !== "File") {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "UnsupportedEntry",
          phase,
          "Plugin ledger must be a regular file",
          ledgerPath
        )
      );
    }
    const size = Number(stat.size);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_PLUGIN_LEDGER_BYTES) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "LimitExceeded",
          phase,
          "Plugin ledger exceeds bounded size",
          ledgerPath
        )
      );
    }
    const bytes = yield* kernel.fs
      .readFile(ledgerPath)
      .pipe(mapLedgerFs(operation, ledgerPath, phase));
    const rawText = yield* Effect.try({
      try: () => utf8Decoder.decode(bytes),
      catch: () =>
        ledgerFailure(
          operation,
          "ProtocolFailed",
          phase,
          "Plugin ledger is not valid UTF-8",
          ledgerPath
        ),
    });
    const decoded = yield* decodeLedgerJson(operation, PluginLedgerSchema, rawText, phase);
    if (new Set(decoded.plugins.map((entry) => entry.name)).size !== decoded.plugins.length) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "ProtocolFailed",
          phase,
          "Antigravity plugin ledger contains duplicate plugin names",
          ledgerPath
        )
      );
    }
    return Object.freeze(
      decoded.plugins.map((entry) => {
        const accepted =
          entry.acceptedTreeSha256s === undefined
            ? [entry.installedTreeSha256]
            : [...new Set([entry.installedTreeSha256, ...entry.acceptedTreeSha256s])].slice(0, 2);
        return Object.freeze({
          name: entry.name,
          marketplaceIdentity: entry.marketplaceIdentity,
          installedTreeSha256: entry.installedTreeSha256,
          acceptedTreeSha256s: Object.freeze(accepted),
        });
      })
    );
  });
}

/**
 * Records a pending plugin install in `.habitat-plugin-ledger.json` BEFORE invoking `agy plugin install`
 * so neither pre-copy failure nor post-copy crash/non-zero exit can strand ownership attribution.
 */
export function recordPendingPluginInstall(
  kernel: EffectPlatformNodeProviderKernel,
  existingLedger: readonly PluginLedgerEntry[],
  input: Readonly<{
    name: string;
    marketplaceIdentity: string;
    previousTreeSha256: string | null;
    stagedTreeSha256: string;
  }>
): Effect.Effect<Readonly<{ needsPostInstallSettle: boolean }>, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const accepted =
      input.previousTreeSha256 !== null && input.previousTreeSha256 !== input.stagedTreeSha256
        ? Object.freeze([input.previousTreeSha256, input.stagedTreeSha256])
        : Object.freeze([input.stagedTreeSha256]);

    const byName = new Map(existingLedger.map((entry) => [entry.name, entry] as const));
    byName.set(
      input.name,
      Object.freeze({
        name: input.name,
        marketplaceIdentity: input.marketplaceIdentity,
        installedTreeSha256: input.stagedTreeSha256,
        acceptedTreeSha256s: accepted,
      })
    );
    yield* writePluginLedger(kernel, "plugin-install", [...byName.values()], "not-started");
    return Object.freeze({ needsPostInstallSettle: accepted.length > 1 });
  });
}

/**
 * Narrows `acceptedTreeSha256s` to `[stagedTreeSha256]` once `agy plugin install` completes cleanly.
 */
export function settlePluginInstall(
  kernel: EffectPlatformNodeProviderKernel,
  input: Readonly<{
    name: string;
    marketplaceIdentity: string;
    stagedTreeSha256: string;
  }>
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const existing = yield* readPluginLedger(kernel, "plugin-install", "command-returned");
    const byName = new Map(existing.map((entry) => [entry.name, entry] as const));
    byName.set(
      input.name,
      Object.freeze({
        name: input.name,
        marketplaceIdentity: input.marketplaceIdentity,
        installedTreeSha256: input.stagedTreeSha256,
        acceptedTreeSha256s: Object.freeze([input.stagedTreeSha256]),
      })
    );
    yield* writePluginLedger(kernel, "plugin-install", [...byName.values()], "command-returned");
  });
}

/**
 * Removes only `removedName` from `.habitat-plugin-ledger.json` without pruning unrelated entries.
 */
export function deletePluginLedgerEntry(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  removedName: string
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const existing = yield* readPluginLedger(kernel, operation, "command-returned");
    const retained = existing.filter((entry) => entry.name !== removedName);
    if (retained.length === existing.length) {
      return;
    }
    yield* writePluginLedger(kernel, operation, retained, "command-returned");
  });
}

/**
 * Sweeps crash-leftover `<geminiRoot>/config/.habitat-plugin-ledger.json.tmp-*` and
 * `<geminiRoot>/config/.habitat-host-mcp-ledger.json.tmp-*` regular files and
 * `<geminiRoot>/config/marketplaces/.staging-*` entries at the start of serialized provider
 * mutations without following symbolic links.
 */
export function sweepAntigravityTransientArtifacts(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const geminiExists = yield* kernel.fs
      .exists(kernel.geminiRoot)
      .pipe(mapLedgerFs(operation, kernel.geminiRoot, "not-started"));
    if (!geminiExists) return;

    yield* kernel
      .requireLocalDirectory(operation, kernel.geminiRoot)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const })));

    const configDir = kernel.paths.join(kernel.geminiRoot, "config");
    if (!isContained(kernel.paths, kernel.home, configDir)) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          "not-started",
          "Antigravity config directory escaped the explicit provider home",
          configDir
        )
      );
    }
    const configExists = yield* kernel.fs
      .exists(configDir)
      .pipe(mapLedgerFs(operation, configDir, "not-started"));
    if (!configExists) return;

    const verifiedConfigDir = yield* kernel
      .requireLocalDirectory(operation, configDir)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const })));

    const pluginLedgerTempPrefix = `${PLUGIN_LEDGER_FILENAME}.tmp-`;
    const hostMcpLedgerTempPrefix = `${HOST_MCP_LEDGER_FILENAME}.tmp-`;
    const configEntries = yield* kernel.fs
      .readDirectory(verifiedConfigDir)
      .pipe(mapLedgerFs(operation, verifiedConfigDir, "not-started"));
    for (const name of [...configEntries].sort(compareText)) {
      if (!name.startsWith(pluginLedgerTempPrefix) && !name.startsWith(hostMcpLedgerTempPrefix)) {
        continue;
      }
      const candidate = kernel.paths.join(verifiedConfigDir, name);
      if (!isContained(kernel.paths, verifiedConfigDir, candidate)) {
        return yield* Effect.fail(
          ledgerFailure(
            operation,
            "Aliased",
            "not-started",
            "Transient ledger temp file escaped config directory",
            candidate
          )
        );
      }
      const info = yield* lstatOptional(kernel, operation, candidate);
      if (info === null) continue;
      if (info.type === "SymbolicLink") {
        return yield* Effect.fail(
          ledgerFailure(
            operation,
            "Aliased",
            "not-started",
            "Transient ledger temp path is aliased",
            candidate
          )
        );
      }
      if (info.type === "File") {
        yield* kernel.fs
          .remove(candidate, { force: true })
          .pipe(mapLedgerFs(operation, candidate, "not-started"));
      } else if (info.type === "Directory") {
        const verifiedEmptyCandidate = yield* kernel
          .requireLocalDirectory(operation, candidate)
          .pipe(Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const })));
        const children = yield* kernel.fs
          .readDirectory(verifiedEmptyCandidate)
          .pipe(mapLedgerFs(operation, verifiedEmptyCandidate, "not-started"));
        if (children.length === 0) {
          yield* kernel.fs
            .remove(verifiedEmptyCandidate, { recursive: true, force: true })
            .pipe(mapLedgerFs(operation, verifiedEmptyCandidate, "not-started"));
        }
      }
    }

    const marketplacesDir = kernel.paths.join(verifiedConfigDir, "marketplaces");
    const marketplacesExists = yield* kernel.fs
      .exists(marketplacesDir)
      .pipe(mapLedgerFs(operation, marketplacesDir, "not-started"));
    if (!marketplacesExists) return;

    const verifiedMarketplacesDir = yield* kernel
      .requireLocalDirectory(operation, marketplacesDir)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const })));

    const marketplaceEntries = yield* kernel.fs
      .readDirectory(verifiedMarketplacesDir)
      .pipe(mapLedgerFs(operation, verifiedMarketplacesDir, "not-started"));
    for (const name of [...marketplaceEntries].sort(compareText)) {
      if (!name.startsWith(".staging-")) continue;
      const candidate = kernel.paths.join(verifiedMarketplacesDir, name);
      yield* removeContainedTransientEntry(kernel, operation, verifiedMarketplacesDir, candidate);
    }
  });
}

function removeContainedTransientEntry(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  containmentRoot: string,
  candidate: string
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (!isContained(kernel.paths, containmentRoot, candidate)) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          "not-started",
          "Transient staging entry escaped marketplaces directory",
          candidate
        )
      );
    }
    const info = yield* lstatOptional(kernel, operation, candidate);
    if (info === null) return;
    if (info.type === "SymbolicLink") {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          "not-started",
          "Transient staging entry is aliased",
          candidate
        )
      );
    }
    if (info.type === "Directory") {
      const children = yield* kernel.fs
        .readDirectory(candidate)
        .pipe(mapLedgerFs(operation, candidate, "not-started"));
      for (const child of [...children].sort(compareText)) {
        yield* removeContainedTransientEntry(
          kernel,
          operation,
          containmentRoot,
          kernel.paths.join(candidate, child)
        );
      }
      yield* kernel.fs
        .remove(candidate, { recursive: true, force: true })
        .pipe(mapLedgerFs(operation, candidate, "not-started"));
      return;
    }
    yield* kernel.fs
      .remove(candidate, { force: true })
      .pipe(mapLedgerFs(operation, candidate, "not-started"));
  });
}

function lstatOptional(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  candidate: string
) {
  return kernel.fs.lstat(candidate).pipe(
    Effect.catchIf(
      (cause) => cause.reason._tag === "NotFound",
      () => Effect.succeed(null)
    ),
    mapLedgerFs(operation, candidate, "not-started")
  );
}

function writePluginLedger(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  entries: readonly PluginLedgerEntry[],
  phase: NativeProviderCommandPhase
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const configDir = kernel.paths.join(kernel.geminiRoot, "config");
    yield* kernel.fs
      .makeDirectory(configDir, { recursive: true })
      .pipe(mapLedgerFs(operation, configDir, phase));
    const verifiedConfigDir = yield* kernel
      .requireLocalDirectory(operation, configDir)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: phase })));
    if (!isContained(kernel.paths, kernel.home, verifiedConfigDir)) {
      return yield* Effect.fail(
        ledgerFailure(
          operation,
          "Aliased",
          phase,
          "Antigravity config directory escaped the explicit provider home",
          verifiedConfigDir
        )
      );
    }

    const sorted = [...entries]
      .sort((left, right) => compareText(left.name, right.name))
      .map((entry) => ({
        name: entry.name,
        marketplaceIdentity: entry.marketplaceIdentity,
        installedTreeSha256: entry.installedTreeSha256,
        acceptedTreeSha256s: [...entry.acceptedTreeSha256s],
      }));
    const payload = utf8Encoder.encode(
      `${JSON.stringify({ schemaVersion: 1, plugins: sorted }, null, 2)}\n`
    );
    const tempName = `${PLUGIN_LEDGER_FILENAME}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
    const tempPath = kernel.paths.join(verifiedConfigDir, tempName);
    const targetPath = kernel.paths.join(verifiedConfigDir, PLUGIN_LEDGER_FILENAME);

    return yield* Effect.acquireUseRelease(
      kernel.fs.writeFile(tempPath, payload, { flag: "wx", mode: 0o644 }).pipe(
        Effect.tapError(() => kernel.fs.remove(tempPath, { force: true }).pipe(Effect.ignore)),
        mapLedgerFs(operation, tempPath, phase),
        Effect.as(tempPath)
      ),
      () =>
        kernel.fs
          .chmod(tempPath, 0o644)
          .pipe(
            mapLedgerFs(operation, tempPath, phase),
            Effect.andThen(
              kernel.fs.rename(tempPath, targetPath).pipe(mapLedgerFs(operation, targetPath, phase))
            )
          ),
      (createdTemp) => kernel.fs.remove(createdTemp, { force: true }).pipe(Effect.ignore)
    );
  });
}

function decodeLedgerJson<const Schema extends TSchema>(
  operation: NativeAgentProviderOperation,
  schema: Schema,
  text: string,
  phase: NativeProviderCommandPhase
): Effect.Effect<Static<Schema>, NativeAgentProviderFailure> {
  return Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: (cause) =>
      ledgerFailure(
        operation,
        "InvalidJson",
        phase,
        cause instanceof Error ? cause.message : String(cause)
      ),
  }).pipe(
    Effect.flatMap((value) =>
      Value.Check(schema, value)
        ? Effect.succeed(value)
        : Effect.fail(
            ledgerFailure(
              operation,
              "ProtocolFailed",
              phase,
              "Antigravity plugin ledger did not match expected schema"
            )
          )
    )
  );
}

function mapLedgerFs(
  operation: NativeAgentProviderOperation,
  candidate: string | undefined,
  phase: NativeProviderCommandPhase
) {
  return <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        ledgerFailure(
          operation,
          cause.reason._tag === "NotFound" ? "Missing" : "FilesystemFailed",
          phase,
          cause.message,
          candidate
        )
      )
    );
}

function ledgerFailure(
  operation: NativeAgentProviderFailure["operation"],
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  detail: string,
  candidate?: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "antigravity",
    operation,
    reason,
    commandPhase,
    ...(candidate === undefined ? {} : { path: candidate }),
    detail: detail.slice(0, 4_096),
  });
}

function isContained(
  paths: EffectPlatformNodeProviderKernel["paths"],
  root: string,
  candidate: string
): boolean {
  const relative = paths.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(relative)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
