import type {
  ClaudeMarketplaceAddOptions,
  ClaudePluginStagingCheck,
  NativeAgentProviderFailure,
  NativeAgentProviderSession,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderMutationResult,
} from "@habitat-ai/resource-native-agent-provider";
import {
  ClaudeMarketplaceAddPlanSchema,
  NativeProviderCapabilitiesSchema,
  NativeProviderInventorySchema,
  NativeProviderPluginFileBatchesSchema,
  NativeProviderPluginFilesSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { MAX_VERSIONED_CONTENT_ENTRIES } from "@habitat-ai/resource-versioned-content";
import { Clock, Effect, Result, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { Value } from "typebox/value";
import type { GitLocator } from "../../../model/dto/current-main-git";
import {
  CURRENT_MAIN_V3_RECORD_PATH,
  MAX_CURRENT_MAIN_V3_RECORD_BYTES,
} from "../../../model/dto/current-main-record";
import type { CanonicalChannelSelection } from "../../../model/dto/current-main-selection";
import type { ReleaseRelativePath } from "../../../model/dto/release-identity";
import { parseCanonicalRef } from "../../../model/policy/current-main-git";
import { decodeGitLocator } from "../../../model/policy/current-main-locator";
import {
  CURRENT_MAIN_SELECTION_REF,
  type CurrentMainInspection,
  classifyCurrentMainAncestry,
  classifyCurrentMainInspection,
  classifyCurrentMainRecord,
  classifyCurrentMainReleaseInput,
  classifySelectedGitBlob,
  classifySelectedGitRef,
  currentMainRecordSelection,
  currentMainReleaseInputSelection,
  finishCurrentMainSelection,
  MAX_CURRENT_MAIN_GIT_BLOB_BYTES,
} from "../../../model/policy/current-main-selection";
import { deriveReleaseSelection } from "../../../model/policy/release-derivation";
import { MAX_RELEASE_SET_PAYLOAD_BYTES } from "../../../model/policy/release-payload-accounting";
import {
  type ConfirmedNativeOperation,
  MAX_PROVIDER_FACTS,
  MAX_PROVIDER_ISSUES,
  type ProviderAppliedSyncResult,
  type ProviderIssue,
  type ProviderMutationTargetResult,
  type ProviderSyncPreflightTarget,
  type ProviderSyncPreviewTarget,
  type ProviderSyncResult,
  type ProviderTarget,
  type VerificationFact,
} from "../model/dto/provider-lifecycle";
import type { SelectedContent } from "../model/dto/selected-content";
import { withClaudeRegistrationObservations } from "../model/policy/claude-registration-observation";
import type { CodexSkillPreviewScope } from "../model/policy/codex-skill-discovery";
import {
  hasCanonicalProviderHomes,
  hasConsistentSshLocationWorkspaces,
} from "../model/policy/disposable-root";
import {
  classifyNativeMutationStep,
  claudeRetirementIssue,
  codexMarketplaceRefreshCandidates,
  completedMutationTarget,
  failedMutationTarget,
  finalNativeAssessmentIssue,
  marketplaceRefreshIssue,
  type NativeCommandAttempt,
  type NativeInventoryAttempt,
  type NativeMutationPlanStep,
  type NativeMutationStep,
  nativeCommandIsRequired,
  notAttemptedAfterMutation,
  planNativeTargetMutation,
  planOmittedRetirement,
  previewNativeTargetPlan,
  retainCodexRefreshProof,
  retiredOmittedMcpFacts,
  retirementMarketplaceIssue,
  revalidateCodexOmittedPluginRemoval,
  uncertainMutationTarget,
} from "../model/policy/native-mutation";
import {
  allTargetsConverged,
  assessNativePluginFileBatch,
  assessNativePluginFiles,
  assessNativeTarget,
  batchNativePluginFileReads,
  blockedTargetResults,
  codexDisabledMutationIssue,
  codexDisabledPreservationDigest,
  codexDisabledPreservationIssue,
  codexMarketplaceRefreshOmittedPluginIssue,
  convergedMutationTargetResult,
  failedNativePluginFileBatch,
  failedNativePluginFiles,
  hasBlockingAssessment,
  hasOneExactMarketplace,
  type NativeAvailableTargetAssessment,
  type NativePluginFileAssessment,
  type NativePluginFileReadPlan,
  type NativeReconciliationPolicy,
  type NativeTargetAssessment,
  type NativeUnavailableTargetAssessment,
  nativePluginFileBatchRequest,
  nativePluginFileReadRequest,
  planNativePluginFileReads,
  unavailableNativeTarget,
  verificationFiles,
} from "../model/policy/native-state";
import {
  boundProviderIssues,
  canonicalProviderTargets,
  collectTargetIssues,
  mutationClassification,
  rejectedTargets,
  sourceChangedTargets,
  syncPreflightResult,
  syncPreviewResult,
} from "../model/policy/operation-result";
import {
  appendRemoteOutput,
  blockedGroupPreflightTargets,
  notAttemptedRemoteTargets,
  partitionProviderTargetsByLocation,
  REMOTE_STDERR_LIMIT_BYTES,
  REMOTE_STDOUT_LIMIT_BYTES,
  type RemoteProcessFacts,
  type RemoteSshRequest,
  type RemoteSshTargetGroup,
  remoteApplyRequest,
  remoteApplyTargets,
  remoteOutputCapture,
  remotePreviewRequest,
  remotePreviewTargets,
  revalidateRemoteCodexDisabledPreservation,
  SSH_FORCE_KILL_AFTER,
  unavailableRemoteProcessFacts,
} from "../model/policy/remote-ssh";
import {
  observesCodexRuntimeMcp,
  runtimeInventoryOptions,
} from "../model/policy/runtime-capabilities";
import {
  constructSelectedContent,
  providerIssue,
  providerSelectionResolution,
  sameSelectedContent,
  selectedContentFromReleaseDerivationFailure,
  selectedContentObservation,
  selectedContentPin,
} from "../model/policy/selected-content";
import {
  CHANNEL_NATIVE_MARKETPLACE_SPARSE_PATHS,
  CHANNEL_SELECTED_CONTENT_PATHS,
  classifyClosingSelectedContentChannel,
  classifyHistoricalMarketplacePredecessor,
  classifySelectedContentChannelAnchor,
  classifySelectedContentChannelPayloads,
  classifySelectedContentChannelReleaseInput,
  classifySelectedContentChannelSelection,
  classifySelectedContentChannelTree,
  classifySelectedContentManifestBlob,
  MAX_CLAUDE_MARKETPLACE_HISTORY_HOPS,
  MAX_NATIVE_MARKETPLACE_MANIFEST_BYTES,
  MAX_SELECTED_CONTENT_MEMBER_PAYLOAD_BYTES,
  MAX_SELECTED_CONTENT_RELEASE_INPUT_BYTES,
  MAX_SELECTED_CONTENT_TREE_BYTES,
  MAX_SELECTED_CONTENT_TREE_ENTRIES,
  NATIVE_MARKETPLACE_MANIFESTS,
  nativeMarketplaceRevision,
  planSelectedContentChannelPayloadRead,
  previousNativeMarketplaceRevision,
  selectSelectedContentChannelManifestEntry,
  validateSelectedNativeMarketplaces,
} from "../model/policy/source-interface";
import { module } from "../module";

/**
 * Authors canonical Provider convergence from a lazily repeated governed
 * channel selection.
 */
export const sync = module.sync.effect(function* ({ context, errors, input, signal }) {
  // Effect can run a synchronous prefix before it attaches the caller's abort listener.
  const checkCancellation = Effect.suspend(() =>
    signal?.aborted ? Effect.interrupt : Effect.void
  );
  yield* checkCancellation;
  const canonicalRequest = Object.freeze({
    ...input,
    targets: canonicalProviderTargets(input.targets),
  });
  if (!hasCanonicalProviderHomes(canonicalRequest.targets)) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({
        message: "Expected a canonical non-root absolute path",
      })
    );
  }
  if (!hasConsistentSshLocationWorkspaces(canonicalRequest.targets)) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({
        message:
          "Targets on the same SSH location must declare the same remote content workspace and executable search path",
      })
    );
  }
  const locator = decodeGitLocator(canonicalRequest.locator);

  /**
   * Dispatches one policy-built SSH request through the ready child-process resource and
   * returns only bounded observed facts; policy classifies them.
   */
  const dispatchRemote = (request: RemoteSshRequest): Effect.Effect<RemoteProcessFacts> => {
    const childProcess = context.childProcess;
    if (childProcess === undefined) return Effect.succeed(unavailableRemoteProcessFacts());
    return Effect.gen(function* () {
      const stdout = remoteOutputCapture(REMOTE_STDOUT_LIMIT_BYTES);
      const stderr = remoteOutputCapture(REMOTE_STDERR_LIMIT_BYTES);
      const capture = (stream: Stream.Stream<Uint8Array, unknown>, into: typeof stdout) =>
        Stream.runForEach(stream, (chunk) =>
          appendRemoteOutput(into, chunk)
            ? Effect.void
            : Effect.fail(`SSH output exceeded ${into.limit} bytes.`)
        );
      let started = false;
      let exitCode: number | undefined;
      const attempt = yield* Effect.result(
        Effect.scoped(
          Effect.gen(function* () {
            yield* checkCancellation;
            const child = yield* childProcess.spawn(
              ChildProcess.make("ssh", request.args, {
                extendEnv: true,
                // The remote sync observes EOF as cancellation. Keep the pipe open until SSH exits.
                stdin: { stream: Stream.make(Uint8Array.of(1)), endOnDone: false },
                forceKillAfter: SSH_FORCE_KILL_AFTER,
              })
            );
            started = true;
            yield* Effect.all(
              [
                capture(child.stdout, stdout),
                capture(child.stderr, stderr),
                child.exitCode.pipe(
                  Effect.tap((code) =>
                    Effect.sync(() => {
                      exitCode = Number(code);
                    })
                  )
                ),
              ],
              { concurrency: "unbounded" }
            );
          })
        )
      );
      const failed = Result.isFailure(attempt);
      return Object.freeze({
        capability: true,
        started,
        failure: failed
          ? attempt.failure instanceof Error && attempt.failure.message.length > 0
            ? attempt.failure.message
            : String(attempt.failure)
          : undefined,
        exitCode: failed ? undefined : exitCode,
        stdout,
        stderr,
      });
    });
  };

  const dryRun = canonicalRequest.dryRun === true;
  if (!dryRun && canonicalRequest.codexSkillObservation !== undefined) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({ message: "Codex skill discovery is admitted only for dry-run sync." })
    );
  }
  const applyPreflight = canonicalRequest.applyPreflight === true;
  if (
    applyPreflight &&
    (dryRun ||
      canonicalRequest.expectedSelectionPin === undefined ||
      canonicalRequest.codexSkillObservation !== undefined ||
      canonicalRequest.targets.some((target) => target.location !== undefined))
  ) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({
        message:
          "SSH apply preparation requires a pinned local request without dry-run or discovery.",
      })
    );
  }
  const expectedPreservation = canonicalRequest.expectedCodexDisabledPreservation;
  const expectedPin = canonicalRequest.expectedSelectionPin;
  const { claudeFromRef } = canonicalRequest;
  if (
    claudeFromRef !== undefined &&
    (expectedPin === undefined ||
      !canonicalRequest.targets.some((target) => target.provider === "claude") ||
      !parseCanonicalRef("refs/tags/" + claudeFromRef, "claudeFromRef").ok)
  ) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({
        message: "Claude catch-up requires a bare Git tag, a Claude target and a selection pin.",
      })
    );
  }
  const codexTargets = canonicalRequest.targets.filter(({ provider }) => provider === "codex");
  if (
    expectedPreservation !== undefined &&
    (applyPreflight ||
      dryRun ||
      expectedPin === undefined ||
      canonicalRequest.targets.some((target) => target.location !== undefined) ||
      expectedPreservation.length !== codexTargets.length)
  ) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({
        message: "SSH Codex apply requires one preservation digest per pinned local Codex target.",
      })
    );
  }
  const preservationByHome = new Map(
    codexTargets.map(({ home }, index) => [home, expectedPreservation?.[index]] as const)
  );
  const checkPreservation = (
    assessments: readonly NativeTargetAssessment[]
  ): readonly NativeTargetAssessment[] => {
    if (expectedPreservation === undefined || expectedPin === undefined) return assessments;
    return Object.freeze(
      assessments.map((assessment) => {
        if (assessment.kind === "Unavailable" || assessment.target.provider !== "codex") {
          return assessment;
        }
        const expected = preservationByHome.get(assessment.target.home);
        if (
          expected !== undefined &&
          expected === codexDisabledPreservationDigest(assessment, expectedPin)
        ) {
          return assessment;
        }
        return Object.freeze({
          ...assessment,
          failed: true,
          issues: Object.freeze(
            [
              providerIssue(
                "NativeObservationFailed",
                "Codex disabled-member preservation evidence changed before SSH apply."
              ),
              ...assessment.issues,
            ].slice(0, MAX_PROVIDER_ISSUES)
          ),
        });
      })
    );
  };

  const withPreparedPreservation = (
    preview: ProviderSyncPreviewTarget,
    assessment: NativeTargetAssessment | undefined
  ): ProviderSyncPreviewTarget =>
    applyPreflight &&
    expectedPin !== undefined &&
    assessment?.kind === "Available" &&
    assessment.target.provider === "codex" &&
    (preview.classification === "Converged" || preview.classification === "Planned")
      ? Object.freeze({
          ...preview,
          codexDisabledPreservation: codexDisabledPreservationDigest(assessment, expectedPin),
        })
      : preview;

  // Both modes stop before any plan is applied. Only public dry-run guards native startup.
  const planOnly = dryRun || applyPreflight;
  // One observation names one local home. Its full inventory is evidence for discovery only.
  const installedPluginIds = new Set<string>();
  const discoveryScope: CodexSkillPreviewScope | undefined = planOnly
    ? {
        requireReadOnlyInventory: dryRun,
        installedPluginIds,
        observation: canonicalRequest.codexSkillObservation,
        local:
          canonicalRequest.codexSkillObservation !== undefined &&
          context.nativeProviders.codex.readSkillDiscoveryScope !== undefined
            ? yield* context.nativeProviders.codex.readSkillDiscoveryScope()
            : undefined,
        now: yield* Clock.currentTimeMillis,
      }
    : undefined;
  const finishPreflight = (
    selection: ProviderSyncResult["selection"],
    targets: readonly ProviderSyncPreflightTarget[],
    content?: SelectedContent,
    preparedAssessments?: readonly NativeTargetAssessment[]
  ) =>
    applyPreflight && preparedAssessments !== undefined
      ? syncPreviewResult(
          selection,
          targets.map((target, index) =>
            withPreparedPreservation(
              { ...target, operations: [], plannedSteps: [] },
              preparedAssessments[index]
            )
          ),
          discoveryScope,
          content
        )
      : syncPreflightResult(planOnly, selection, targets, discoveryScope, content);

  const nativePolicy: NativeReconciliationPolicy = Object.freeze({ retireOmitted: true });

  type AvailableNativeTarget = Readonly<{
    kind: "Available";
    session: NativeAgentProviderSession;
    assessment: NativeAvailableTargetAssessment;
    claudeMarketplaceAdd?: ClaudeMarketplaceAddOptions;
  }>;
  type UnavailableNativeTarget = Readonly<{
    kind: "Unavailable";
    assessment: NativeUnavailableTargetAssessment;
  }>;
  type NativeTargetObservation = AvailableNativeTarget | UnavailableNativeTarget;

  const observeInventory = (
    content: SelectedContent,
    session: NativeAgentProviderSession,
    observeMcpServers = content.hostMcpServers.length > 0,
    observeRuntimeCapabilities = false
  ): Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure> => {
    const marketplaceIdentity =
      session.provider === "codex" ? content.marketplace.identity : undefined;
    return session
      .inventory({
        observeMcpServers:
          observeMcpServers ||
          (observeRuntimeCapabilities &&
            session.provider === "codex" &&
            observesCodexRuntimeMcp(content)),
        ...runtimeInventoryOptions(content, session.provider, observeRuntimeCapabilities),
        ...(marketplaceIdentity === undefined
          ? {}
          : { observePluginConfigForMarketplace: marketplaceIdentity }),
      })
      .pipe(
        Effect.filterOrFail(
          (inventory) =>
            marketplaceIdentity === undefined ||
            inventory?.pluginConfig?.marketplaceIdentity === marketplaceIdentity,
          (): NativeAgentProviderFailure => ({
            _tag: "NativeAgentProviderFailure",
            provider: "codex",
            operation: "inventory",
            commandPhase: "not-started",
            reason: "ProtocolFailed",
            detail:
              "Codex did not report user-config plugin selectors for the selected marketplace.",
          })
        )
      );
  };

  const readSelectedFiles = (
    session: NativeAgentProviderSession,
    plans: readonly NativePluginFileReadPlan[]
  ): Effect.Effect<readonly NativePluginFileAssessment[]> =>
    Effect.gen(function* () {
      const fileAssessments: NativePluginFileAssessment[] = [];
      for (const batch of batchNativePluginFileReads(plans)) {
        const attempt = yield* Effect.result(
          session.readPluginFileBatches(nativePluginFileBatchRequest(batch))
        );
        fileAssessments.push(
          ...(Result.isFailure(attempt)
            ? failedNativePluginFileBatch(
                batch,
                (plan) =>
                  `Could not read the selected files for ${plan.selector}: ${attempt.failure.detail}`
              )
            : !Value.Check(NativeProviderPluginFileBatchesSchema, attempt.success)
              ? failedNativePluginFileBatch(
                  batch,
                  (plan) => `Native provider returned an invalid file batch for ${plan.selector}.`
                )
              : assessNativePluginFileBatch(batch, attempt.success))
        );
      }
      return fileAssessments;
    });

  /** Reads selected files and classifies one already-admitted native inventory. */
  const assessInventory = (
    content: SelectedContent,
    target: ProviderTarget,
    session: NativeAgentProviderSession,
    capabilities: NativeProviderCapabilities,
    inventory: NativeProviderInventory,
    mutationIntent: boolean,
    previous?: NativeTargetAssessment,
    requireExactDisabledMarketplace = false
  ): Effect.Effect<NativeAvailableTargetAssessment> =>
    Effect.gen(function* () {
      const fileAssessments = yield* readSelectedFiles(
        session,
        planNativePluginFileReads(content, target, inventory)
      );
      const assessment = assessNativeTarget(
        content,
        target,
        capabilities,
        inventory,
        fileAssessments,
        nativePolicy,
        mutationIntent,
        previous,
        requireExactDisabledMarketplace
      );
      if (session.provider === "claude" && !assessment.failed && !assessment.collision) {
        const updates = assessment.members.flatMap(({ update }) => (update ? [update] : []));
        if (updates.length) {
          const inspection = yield* Effect.result(session.inspectPluginUpdates(updates));
          if (Result.isFailure(inspection)) {
            const { selector, failure } = inspection.failure;
            const issue =
              selector === undefined
                ? providerIssue(
                    "CapabilityMissing",
                    "Cannot inspect Claude updates for this target. " + failure.detail
                  )
                : providerIssue(
                    "CapabilityMissing",
                    "Cannot refresh " + selector + ". " + failure.detail,
                    assessment.members.find((item) => item.selector === selector)?.member.pluginId
                  );
            return {
              ...assessment,
              failed: true,
              issues: [issue],
            };
          }
        }
      }
      const sources = dryRun ? inventory.codexMissingLocalCatalogSources : undefined;
      if (sources === undefined) return assessment;
      const missingSources: VerificationFact = Object.freeze({
        kind: "codex-local-catalog-sources-missing",
        subject: "Codex local marketplace catalogs",
        detail: "These catalog entries still declare local sources that could not be found.",
        sources,
      });
      return Object.freeze({
        ...assessment,
        facts: Object.freeze([
          missingSources,
          ...assessment.facts.slice(0, MAX_PROVIDER_FACTS - 1),
        ]),
      });
    });

  /**
   * Acquires and preflights one target through its ready native resource.
   *
   * Probe and inventory remain concurrent inside the target. The returned
   * session is invocation-local and is reused only by the final mutation pass.
   */
  const observeTarget = (
    content: SelectedContent,
    target: ProviderTarget,
    marketplaceRevisionProof: Effect.Effect<string | undefined>,
    previous?: NativeTargetAssessment
  ): Effect.Effect<NativeTargetObservation> =>
    Effect.gen(function* () {
      const { codex, claude, antigravity } = context.nativeProviders;
      const requiresReadOnly = dryRun && target.provider === "codex";
      let acquire: Effect.Effect<NativeAgentProviderSession, NativeAgentProviderFailure>;
      if (requiresReadOnly) {
        if (codex.acquireReadOnly === undefined) {
          return Object.freeze({
            kind: "Unavailable" as const,
            assessment: unavailableNativeTarget(
              target,
              "OS-enforced read-only Codex inventory is unavailable for this provider."
            ),
          });
        }
        acquire = codex.acquireReadOnly({ home: target.home });
      } else {
        const provider =
          target.provider === "codex" ? codex : target.provider === "claude" ? claude : antigravity;
        acquire = provider.acquire({ home: target.home });
      }
      const acquisition = yield* Effect.result(acquire);
      if (Result.isFailure(acquisition)) {
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: unavailableNativeTarget(
            target,
            `Native provider acquisition failed: ${acquisition.failure.detail}`
          ),
        });
      }
      const session = acquisition.success;
      if (session.provider !== target.provider || session.home !== target.home) {
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: unavailableNativeTarget(
            target,
            "Native provider acquisition returned a session for a different target."
          ),
        });
      }

      const observation: Effect.Effect<
        readonly [NativeProviderCapabilities, NativeProviderInventory],
        NativeAgentProviderFailure
      > = Effect.all(
        [session.probe(), observeInventory(content, session, undefined, true)] as const,
        {
          concurrency: 2,
        }
      );
      const observed = yield* Effect.result(observation);
      if (Result.isFailure(observed)) {
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: unavailableNativeTarget(
            target,
            `Native provider inspection failed: ${observed.failure.detail}`
          ),
        });
      }
      const [capabilities, inventory] = observed.success;
      if (
        !Value.Check(NativeProviderCapabilitiesSchema, capabilities) ||
        !Value.Check(NativeProviderInventorySchema, inventory) ||
        capabilities.provider !== target.provider ||
        inventory.provider !== target.provider ||
        capabilities.home !== target.home ||
        ((session.provider === "claude" || session.provider === "antigravity") &&
          (typeof session.enablePlugin !== "function" ||
            !new Set<string>(capabilities.capabilities).has("plugin-enable")))
      ) {
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: unavailableNativeTarget(
            target,
            "Native provider inspection returned facts for a different target."
          ),
        });
      }

      const nativeAssessment = yield* assessInventory(
        content,
        target,
        session,
        capabilities,
        inventory,
        true,
        previous
      );
      const assessment = dryRun
        ? withClaudeRegistrationObservations(nativeAssessment, inventory)
        : nativeAssessment;
      const available = { kind: "Available" as const, session, assessment };
      const { identity, source } = content.marketplace;
      if (
        !assessment.marketplaceRefreshRequired ||
        assessment.failed ||
        assessment.collision ||
        session.provider !== "claude" ||
        source.kind !== "git"
      ) {
        return Object.freeze(available);
      }
      if (typeof session.inspectMarketplaceAdd !== "function") {
        if (claudeFromRef === undefined) return Object.freeze(available);
        const unavailable = unavailableNativeTarget(
          target,
          "Claude catch-up requires native marketplace add preflight."
        );
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: dryRun
            ? withClaudeRegistrationObservations(unavailable, inventory)
            : unavailable,
        });
      }

      const priorRevision =
        claudeFromRef === undefined ? yield* marketplaceRevisionProof : undefined;
      let claudeMarketplaceAdd: ClaudeMarketplaceAddOptions = Object.freeze({
        identity,
        ...(priorRevision === undefined ? {} : { authorizedPreviousRevision: priorRevision }),
      });
      let admission = yield* Effect.result(
        session.inspectMarketplaceAdd({ ...claudeMarketplaceAdd, source })
      );
      let historyUnavailable = false;
      // Native preflight can admit an ordinary add without reading any history.
      if (
        claudeFromRef !== undefined &&
        claudeFromRef !== source.revision &&
        Result.isSuccess(admission) &&
        Value.Check(ClaudeMarketplaceAddPlanSchema, admission.success) &&
        admission.success.kind === "Blocked"
      ) {
        const registrations = inventory.marketplaces.filter((entry) => entry.identity === identity);
        const registeredSource = registrations.length === 1 ? registrations[0]?.source : undefined;
        if (
          registeredSource?.kind === "git" &&
          registeredSource.repositoryUrl === source.repositoryUrl &&
          registeredSource.revision === claudeFromRef
        ) {
          const reviewedRevision = yield* marketplaceRevisionProof;
          if (reviewedRevision === claudeFromRef) {
            claudeMarketplaceAdd = Object.freeze({
              identity,
              authorizedPreviousRevision: reviewedRevision,
            });
            admission = yield* Effect.result(
              session.inspectMarketplaceAdd({ ...claudeMarketplaceAdd, source })
            );
          } else {
            historyUnavailable = true;
          }
        }
      }
      if (
        Result.isFailure(admission) ||
        !Value.Check(ClaudeMarketplaceAddPlanSchema, admission.success) ||
        (admission.success.kind === "RotatePinnedUserRef" &&
          admission.success.previousRevision !== claudeMarketplaceAdd.authorizedPreviousRevision)
      ) {
        const unavailable = unavailableNativeTarget(
          target,
          Result.isFailure(admission)
            ? `Claude marketplace preflight failed: ${admission.failure.detail}`
            : "Claude returned an invalid marketplace add plan."
        );
        return Object.freeze({
          kind: "Unavailable" as const,
          assessment: dryRun
            ? withClaudeRegistrationObservations(unavailable, inventory)
            : unavailable,
        });
      }

      const plan = admission.success;
      const previewDetail =
        plan.kind === "RotatePinnedUserRef"
          ? [
              `Claude marketplace ${identity} would rotate its user settings ref from ${plan.previousRevision} to ${source.revision}.`,
              plan.policyVisibilityNote,
            ]
              .filter(Boolean)
              .join(" ")
          : plan.policyVisibilityNote;
      const issue =
        plan.kind === "Blocked"
          ? providerIssue(
              "MarketplaceCollision",
              historyUnavailable
                ? `Could not verify Claude ref ${JSON.stringify(claudeFromRef)} in the last ${MAX_CLAUDE_MARKETPLACE_HISTORY_HOPS} releases. Check local tags and selector history on this host. ${plan.detail}`
                : plan.detail
            )
          : dryRun && previewDetail !== undefined
            ? providerIssue("MarketplaceDrift", previewDetail)
            : undefined;
      return Object.freeze({
        ...available,
        claudeMarketplaceAdd,
        assessment:
          issue === undefined
            ? assessment
            : Object.freeze({
                ...assessment,
                collision: plan.kind === "Blocked",
                issues: boundProviderIssues([issue, ...assessment.issues]),
              }),
      });
    });

  /** Preflights every target sequentially before any target can mutate. */
  const observeTargets = (
    content: SelectedContent,
    targets: readonly ProviderTarget[],
    marketplaceRevisionProof: Effect.Effect<string | undefined>,
    previous?: readonly NativeTargetAssessment[]
  ): Effect.Effect<readonly NativeTargetObservation[]> =>
    Effect.forEach(
      targets,
      (target, index) =>
        observeTarget(content, target, marketplaceRevisionProof, previous?.[index]),
      { concurrency: 1 }
    ).pipe(Effect.map((observations) => Object.freeze(observations)));

  /** Recovers best-effort terminal facts without turning evidence into authority. */
  const observeTerminalFacts = (
    content: SelectedContent,
    observation: AvailableNativeTarget
  ): Effect.Effect<readonly VerificationFact[]> =>
    Effect.result(observeInventory(content, observation.session)).pipe(
      Effect.flatMap((attempt) => {
        if (
          Result.isFailure(attempt) ||
          !Value.Check(NativeProviderInventorySchema, attempt.success) ||
          attempt.success.provider !== observation.assessment.target.provider
        ) {
          return Effect.succeed(Object.freeze([]));
        }
        return assessInventory(
          content,
          observation.assessment.target,
          observation.session,
          observation.assessment.capabilities,
          attempt.success,
          false
        ).pipe(Effect.map((assessment) => assessment.facts));
      })
    );

  /** Dispatches one policy-admitted command through the already-acquired session. */
  const nativeCommand = (
    content: SelectedContent,
    { session, claudeMarketplaceAdd, assessment }: AvailableNativeTarget,
    operation: ConfirmedNativeOperation
  ):
    | Readonly<{
        kind: "Ready";
        effect: Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
      }>
    | Readonly<{ kind: "Refused"; issue: ProviderIssue }> => {
    switch (operation.kind) {
      case "marketplace-added":
        return Object.freeze({
          kind: "Ready",
          effect:
            session.provider === "claude" && claudeMarketplaceAdd !== undefined
              ? session.addMarketplace(
                  content.marketplace.source,
                  claudeMarketplaceAdd,
                  assessment.members.flatMap(({ member, update }): ClaudePluginStagingCheck[] => {
                    if (!update) return [];
                    const files = verificationFiles(member, "claude");
                    if (!files) return [];
                    const plan = { member, selector: update.selector, files };
                    return [
                      {
                        update,
                        request: nativePluginFileReadRequest(plan),
                        matches: (observed) => assessNativePluginFiles(plan, observed).matches,
                      },
                    ];
                  })
                )
              : session.addMarketplace(content.marketplace.source),
        });
      case "marketplace-removed":
        return Object.freeze({
          kind: "Ready",
          effect: session.removeMarketplace({ identity: operation.identity }),
        });
      case "plugin-updated": {
        const update = assessment.members.find(
          (member) => member.selector === operation.selector
        )?.update;
        return session.provider === "claude" && update
          ? { kind: "Ready", effect: session.updatePlugin(update) }
          : {
              kind: "Refused",
              issue: providerIssue(
                "CapabilityMissing",
                "Reinspect the Claude user registration before updating."
              ),
            };
      }
      case "plugin-installed":
        return Object.freeze({
          kind: "Ready",
          effect: session.installPlugin({ selector: operation.selector }),
        });
      case "plugin-removed":
        return Object.freeze({
          kind: "Ready",
          effect: session.removePlugin({ selector: operation.selector }),
        });
      case "plugin-enabled":
        return session.provider === "claude" || session.provider === "antigravity"
          ? Object.freeze({
              kind: "Ready",
              effect: session.enablePlugin({ selector: operation.selector }),
            })
          : Object.freeze({
              kind: "Refused",
              issue: providerIssue("CapabilityMissing", "Codex did not expose plugin enablement."),
            });
      case "mcp-added": {
        const desired = content.hostMcpServers.find((entry) => entry.name === operation.name);
        return desired === undefined
          ? Object.freeze({
              kind: "Refused",
              issue: providerIssue(
                "DesiredContentInvalid",
                `Host MCP server ${operation.name} has no selected owner plugin.`
              ),
            })
          : Object.freeze({
              kind: "Ready",
              effect: session.addMcpServer({
                name: operation.name,
                url: operation.url,
                ownerPluginId: desired.ownerPluginId,
              }),
            });
      }
      case "mcp-removed":
        return Object.freeze({
          kind: "Ready",
          effect: session.removeMcpServer({ name: operation.name }),
        });
    }
  };

  /** Attempts one native command and immediately observes its postcondition. */
  const mutateAndObserve = (
    content: SelectedContent,
    observation: AvailableNativeTarget,
    operation: ConfirmedNativeOperation
  ): Effect.Effect<NativeMutationStep> =>
    Effect.gen(function* () {
      yield* checkCancellation;
      const dispatch = nativeCommand(content, observation, operation);
      if (dispatch.kind === "Refused") {
        return Object.freeze({ kind: "Failed", issue: dispatch.issue });
      }
      const commandAttempt = yield* Effect.result(dispatch.effect);
      yield* checkCancellation;
      const command: NativeCommandAttempt = Result.isFailure(commandAttempt)
        ? Object.freeze({
            kind: "Failed",
            commandPhase: commandAttempt.failure.commandPhase,
            detail: commandAttempt.failure.detail,
          })
        : Object.freeze({ kind: "Returned" });

      const inventoryAttempt = yield* Effect.result(
        observeInventory(
          content,
          observation.session,
          content.hostMcpServers.length > 0 ||
            operation.kind === "mcp-added" ||
            operation.kind === "mcp-removed"
        )
      );
      const inventory: NativeInventoryAttempt = Result.isFailure(inventoryAttempt)
        ? Object.freeze({ kind: "Failed", detail: inventoryAttempt.failure.detail })
        : !Value.Check(NativeProviderInventorySchema, inventoryAttempt.success) ||
            inventoryAttempt.success.provider !== observation.assessment.target.provider
          ? Object.freeze({
              kind: "Failed",
              detail: "Native provider returned an invalid inventory after mutation.",
            })
          : Object.freeze({ kind: "Observed", inventory: inventoryAttempt.success });
      return classifyNativeMutationStep(content, operation, command, inventory);
    });

  /** Applies one final-preflight mutation plan through its retained session. */
  const mutateTarget = (
    content: SelectedContent,
    observation: AvailableNativeTarget,
    planSteps: readonly NativeMutationPlanStep[]
  ): Effect.Effect<ProviderMutationTargetResult> =>
    Effect.gen(function* () {
      const { assessment, session } = observation;
      let inventory = assessment.inventory;
      let beforeRefresh = assessment.inventory;
      let codexRefreshCandidates: ReadonlySet<string> | undefined;
      let codexRefreshProof: ReadonlySet<string> | undefined;
      let codexMarketplaceOwnershipLoss: NativeProviderInventory | undefined;
      const operations: ConfirmedNativeOperation[] = [];
      const issues: ProviderIssue[] = [];

      const failGuard = (issue: ProviderIssue): ProviderMutationTargetResult =>
        failedMutationTarget(assessment, operations, Object.freeze([]), [...issues, issue]);

      const preservedSelectors = new Set(
        assessment.members
          .filter((member) => member.preservedDisabledVersion !== undefined)
          .map((member) => member.selector)
      );
      const verifyDisabledMembers = (requireExactMarketplace: boolean) =>
        Effect.gen(function* () {
          if (preservedSelectors.size === 0) return undefined;
          const plans = planNativePluginFileReads(content, assessment.target, inventory).filter(
            (plan) => preservedSelectors.has(plan.selector)
          );
          const files = yield* readSelectedFiles(session, plans);
          return codexDisabledPreservationIssue(
            content,
            assessment,
            inventory,
            files,
            requireExactMarketplace
          );
        });

      const terminalResult = (
        step: NativeMutationStep
      ): Effect.Effect<ProviderMutationTargetResult | undefined> =>
        Effect.gen(function* () {
          if (step.kind === "Failed") {
            return failedMutationTarget(
              assessment,
              operations,
              yield* observeTerminalFacts(content, observation),
              [...issues, step.issue]
            );
          }
          if (step.kind === "Uncertain") {
            return uncertainMutationTarget(
              assessment,
              operations,
              step.attempted,
              yield* observeTerminalFacts(content, observation),
              [...issues, step.issue]
            );
          }
          return undefined;
        });

      const acceptCompletedStep = (
        step: NativeMutationStep,
        operation: ConfirmedNativeOperation
      ): void => {
        if (step.kind !== "Confirmed" && step.kind !== "AlreadySatisfied") return;
        inventory = step.inventory;
        if (step.kind === "Confirmed") operations.push(operation);

        if (session.provider !== "codex") return;
        if (operation.kind === "marketplace-removed") {
          if (step.kind === "Confirmed") {
            codexRefreshCandidates = codexMarketplaceRefreshCandidates(beforeRefresh, inventory);
          }
          return;
        }

        if (!hasOneExactMarketplace(inventory, content)) {
          codexMarketplaceOwnershipLoss ??= inventory;
        }
        const candidates =
          operation.kind === "marketplace-added" && step.kind === "Confirmed"
            ? codexRefreshCandidates
            : codexRefreshProof;
        codexRefreshProof = retainCodexRefreshProof(candidates, inventory);
      };

      for (const plan of planSteps) {
        if (plan.kind === "GuardMarketplaceRefresh") {
          const guardAttempt = yield* Effect.result(observeInventory(content, session));
          if (Result.isFailure(guardAttempt)) {
            return failedMutationTarget(assessment, operations, Object.freeze([]), [
              ...issues,
              providerIssue(
                "NativeObservationFailed",
                `Marketplace could not be reobserved before refresh: ${guardAttempt.failure.detail}`
              ),
            ]);
          }
          if (
            !Value.Check(NativeProviderInventorySchema, guardAttempt.success) ||
            guardAttempt.success.provider !== assessment.target.provider
          ) {
            return failedMutationTarget(assessment, operations, Object.freeze([]), [
              ...issues,
              providerIssue(
                "NativeObservationFailed",
                "Marketplace could not be admitted before refresh."
              ),
            ]);
          }
          inventory = guardAttempt.success;
          const guardIssue =
            marketplaceRefreshIssue(content, inventory) ??
            codexMarketplaceRefreshOmittedPluginIssue(content, assessment.inventory, inventory);
          if (guardIssue !== undefined) {
            return failedMutationTarget(assessment, operations, Object.freeze([]), [
              ...issues,
              guardIssue,
            ]);
          }
          const disabledIssue = yield* verifyDisabledMembers(false);
          if (disabledIssue !== undefined) return failGuard(disabledIssue);
          beforeRefresh = inventory;
          continue;
        }

        if (plan.kind === "VerifyMember") {
          const fileAttempt = yield* Effect.result(
            session.readPluginFiles(nativePluginFileReadRequest(plan.plan))
          );
          const verification = Result.isFailure(fileAttempt)
            ? failedNativePluginFiles(
                plan.plan,
                `Could not read the selected files for ${plan.plan.selector}: ${fileAttempt.failure.detail}`
              )
            : !Value.Check(NativeProviderPluginFilesSchema, fileAttempt.success)
              ? failedNativePluginFiles(
                  plan.plan,
                  `Native provider returned an invalid file batch for ${plan.plan.selector}.`
                )
              : assessNativePluginFiles(plan.plan, fileAttempt.success);
          if (!verification.matches) {
            return failedMutationTarget(
              assessment,
              operations,
              yield* observeTerminalFacts(content, observation),
              [...issues, ...verification.issues]
            );
          }
          continue;
        }

        if (plan.kind === "RetireOmitted") {
          if (session.provider === "claude" && assessment.members.some((member) => member.update)) {
            const current = yield* Effect.result(observeInventory(content, session));
            if (
              Result.isFailure(current) ||
              !Value.Check(NativeProviderInventorySchema, current.success) ||
              current.success.provider !== "claude"
            ) {
              return failGuard(
                providerIssue(
                  "NativeObservationFailed",
                  "Recheck the Claude registration and Git pin before cleanup."
                )
              );
            }
            inventory = current.success;
          }
          const retirement = planOmittedRetirement(
            content,
            beforeRefresh,
            inventory,
            operations.length
          );
          if (!retirement.ok) {
            return failedMutationTarget(assessment, operations, Object.freeze([]), [
              ...issues,
              retirement.issue,
            ]);
          }
          if (retirement.mcpNames.length > 0 || retirement.selectors.length > 0) {
            const installedPlans = planNativePluginFileReads(content, assessment.target, inventory);
            if (installedPlans.length !== content.members.length) {
              return failedMutationTarget(
                assessment,
                operations,
                yield* observeTerminalFacts(content, observation),
                [
                  ...issues,
                  providerIssue(
                    "VerificationFailed",
                    "Selected members must be installed and verified before retiring omitted content."
                  ),
                ]
              );
            }
            const verified = yield* readSelectedFiles(session, installedPlans);
            const mismatches = verified.flatMap((entry) => (entry.matches ? [] : entry.issues));
            if (mismatches.length > 0) {
              return failedMutationTarget(
                assessment,
                operations,
                yield* observeTerminalFacts(content, observation),
                [...issues, ...mismatches]
              );
            }
          }
          for (const name of retirement.mcpNames) {
            const issue = claudeRetirementIssue(content, assessment, inventory);
            if (issue) return failGuard(issue);
            const operation: ConfirmedNativeOperation = Object.freeze({
              kind: "mcp-removed",
              name,
            });
            const step = yield* mutateAndObserve(content, observation, operation);
            const terminal = yield* terminalResult(step);
            if (terminal !== undefined) return terminal;
            acceptCompletedStep(step, operation);
          }
          for (const selector of retirement.selectors) {
            const issue = claudeRetirementIssue(content, assessment, inventory);
            if (issue) return failGuard(issue);
            if (session.provider === "codex") {
              if (!hasOneExactMarketplace(codexMarketplaceOwnershipLoss ?? inventory, content)) {
                return failGuard(retirementMarketplaceIssue());
              }

              const guardAttempt = yield* Effect.result(observeInventory(content, session));
              if (Result.isFailure(guardAttempt)) {
                return failGuard(
                  providerIssue(
                    "NativeObservationFailed",
                    `Codex plugin ${selector} could not be reobserved before removal: ${guardAttempt.failure.detail}`
                  )
                );
              }
              if (
                !Value.Check(NativeProviderInventorySchema, guardAttempt.success) ||
                guardAttempt.success.provider !== session.provider
              ) {
                return failGuard(
                  providerIssue(
                    "NativeObservationFailed",
                    `Codex returned an invalid inventory before removing ${selector}.`
                  )
                );
              }

              inventory = guardAttempt.success;
              codexRefreshProof = retainCodexRefreshProof(codexRefreshProof, inventory);
              const current = revalidateCodexOmittedPluginRemoval(
                content,
                inventory,
                selector,
                codexRefreshProof
              );
              if (!current.ok) return failGuard(current.issue);
              if (!current.present) continue;
            }
            const operation: ConfirmedNativeOperation = Object.freeze({
              kind: "plugin-removed",
              selector,
            });
            const step = yield* mutateAndObserve(content, observation, operation);
            const terminal = yield* terminalResult(step);
            if (terminal !== undefined) return terminal;
            acceptCompletedStep(step, operation);
          }
          continue;
        }

        if (!nativeCommandIsRequired(content, plan, inventory)) continue;
        const { operation } = plan;
        const disabledIssue = codexDisabledMutationIssue(content, assessment, inventory, operation);
        if (disabledIssue !== undefined) return failGuard(disabledIssue);
        if (
          session.provider === "codex" &&
          "selector" in operation &&
          !hasOneExactMarketplace(codexMarketplaceOwnershipLoss ?? inventory, content)
        ) {
          return failGuard(
            providerIssue(
              "MarketplaceCollision",
              `Codex plugin ${operation.selector} requires one exact observed marketplace source before mutation.`
            )
          );
        }
        const step = yield* mutateAndObserve(content, observation, operation);
        const terminal = yield* terminalResult(step);
        if (terminal !== undefined) return terminal;
        acceptCompletedStep(step, operation);
        if (operation.kind === "marketplace-added") {
          const preservationIssue = yield* verifyDisabledMembers(true);
          if (preservationIssue !== undefined) return failGuard(preservationIssue);
        }
      }

      const finalInventoryAttempt = yield* Effect.result(
        observeInventory(
          content,
          session,
          content.hostMcpServers.length > 0 ||
            operations.some(
              (operation) => operation.kind === "mcp-added" || operation.kind === "mcp-removed"
            ),
          true
        )
      );
      if (Result.isFailure(finalInventoryAttempt)) {
        return failedMutationTarget(assessment, operations, Object.freeze([]), [
          ...issues,
          providerIssue(
            "NativeObservationFailed",
            `Final provider state could not be observed: ${finalInventoryAttempt.failure.detail}`
          ),
        ]);
      }
      if (
        !Value.Check(NativeProviderInventorySchema, finalInventoryAttempt.success) ||
        finalInventoryAttempt.success.provider !== assessment.target.provider
      ) {
        return failedMutationTarget(assessment, operations, Object.freeze([]), [
          ...issues,
          providerIssue(
            "NativeObservationFailed",
            "Final provider state returned an invalid inventory."
          ),
        ]);
      }
      const finalAssessment = yield* assessInventory(
        content,
        assessment.target,
        session,
        assessment.capabilities,
        finalInventoryAttempt.success,
        false,
        assessment,
        assessment.marketplaceRefreshRequired
      );
      const finalIssue = finalNativeAssessmentIssue(finalAssessment);
      if (finalIssue !== undefined) {
        return failedMutationTarget(assessment, operations, finalAssessment.facts, [
          ...issues,
          ...finalAssessment.issues,
          finalIssue,
        ]);
      }
      const retiredFacts = retiredOmittedMcpFacts(
        content,
        operations,
        finalInventoryAttempt.success
      );
      return completedMutationTarget(
        assessment,
        operations,
        [...finalAssessment.facts, ...retiredFacts],
        [...issues, ...finalAssessment.issues]
      );
    });

  /** Walks reviewed selectors and verifies only the older tags and their release inputs. */
  const proveClaudeMarketplaceRevision = (
    gitLocator: GitLocator,
    main: CurrentMainInspection,
    root: string,
    selection: CanonicalChannelSelection,
    requestedRevision: string
  ): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const seenRefs = new Set([selection.sourceRef]);
      const seenCommits = new Set([selection.contentCommit]);
      let containingRelease = selection;
      // Keep the combined historical inputs within one release-input read budget.
      let remainingBytes = MAX_SELECTED_CONTENT_RELEASE_INPUT_BYTES;
      for (let hop = 0; hop < MAX_CLAUDE_MARKETPLACE_HISTORY_HOPS; hop += 1) {
        if (remainingBytes <= 0) return undefined;
        const selectorAttempt = yield* Effect.result(
          context.contentWorkspace.readGitBlobAtPath({
            root,
            refName: containingRelease.sourceRef,
            commit: containingRelease.contentCommit,
            tree: containingRelease.contentTree,
            path: CURRENT_MAIN_V3_RECORD_PATH,
            maxBytes: MAX_CURRENT_MAIN_V3_RECORD_BYTES,
          })
        );
        const previous = classifyHistoricalMarketplacePredecessor(
          gitLocator,
          containingRelease,
          selectorAttempt
        );
        if (
          previous === undefined ||
          seenRefs.has(previous.sourceRef) ||
          seenCommits.has(previous.contentCommit)
        ) {
          return undefined;
        }
        seenRefs.add(previous.sourceRef);
        seenCommits.add(previous.contentCommit);

        const refAttempt = yield* Effect.result(
          context.contentWorkspace.inspectGitRef({
            locator: gitLocator.workspacePath,
            remoteSelection: { kind: "All" },
            refName: previous.sourceRef,
          })
        );
        const anchor = classifySelectedContentChannelAnchor(previous.record, refAttempt);
        if (!anchor.ok || anchor.value.observation.root !== root) return undefined;

        const ancestryAttempt = yield* Effect.result(
          context.contentWorkspace.isLocalGitAncestor({
            root,
            ancestorCommit: previous.contentCommit,
            descendantCommit: main.headCommit,
          })
        );
        if (classifyCurrentMainAncestry(ancestryAttempt) !== undefined) return undefined;

        const inputSelection = currentMainReleaseInputSelection(main, previous);
        const inputAttempt = yield* Effect.result(
          context.contentWorkspace.readGitBlobAtPath({
            root,
            refName: inputSelection.ref,
            commit: inputSelection.commit,
            tree: inputSelection.tree,
            path: inputSelection.path,
            maxBytes: remainingBytes,
          })
        );
        const releaseInput = classifySelectedGitBlob(inputSelection, inputAttempt);
        if (
          !releaseInput.ok ||
          releaseInput.value.bytes.byteLength > remainingBytes ||
          classifyCurrentMainReleaseInput(previous, releaseInput.value) !== undefined
        ) {
          return undefined;
        }
        if (nativeMarketplaceRevision(previous.sourceRef) === requestedRevision) {
          return requestedRevision;
        }
        remainingBytes -= releaseInput.value.bytes.byteLength;
        containingRelease = previous.record;
      }
      return undefined;
    });

  /**
   * Performs one complete current-main plus selected-content observation.
   *
   * The Effect is built afresh for each call. The converged path invokes it
   * once; a path that may mutate invokes it once more before native commands.
   */
  const selectChannel = () =>
    !locator.ok
      ? Effect.succeed({
          kind: "Rejected" as const,
          issues: Object.freeze([
            providerIssue("SelectionRejected", `WRONG_REPOSITORY: ${locator.reason}`),
          ]),
        })
      : Effect.gen(function* () {
          const currentMain = yield* Effect.gen(function* () {
            const openingAttempt = yield* Effect.result(
              context.contentWorkspace.inspectGitRef({
                locator: locator.value.workspacePath,
                remoteSelection: { kind: "All" },
                refName: CURRENT_MAIN_SELECTION_REF,
              })
            );
            const opening = classifyCurrentMainInspection(locator.value, openingAttempt);
            if (!opening.ok) return opening.result;

            const recordSelection = currentMainRecordSelection(opening.value);
            const recordRefAttempt = yield* Effect.result(
              context.contentWorkspace.inspectGitRef({
                locator: locator.value.workspacePath,
                remoteSelection: { kind: "All" },
                refName: recordSelection.ref,
              })
            );
            const recordRef = classifySelectedGitRef(
              locator.value,
              recordSelection,
              recordRefAttempt
            );
            if (!recordRef.ok) return recordRef.result;
            const recordBlobAttempt = yield* Effect.result(
              context.contentWorkspace.readGitBlobAtPath({
                root: recordRef.value.root,
                refName: recordSelection.ref,
                commit: recordSelection.commit,
                tree: recordSelection.tree,
                path: recordSelection.path,
                maxBytes: MAX_CURRENT_MAIN_GIT_BLOB_BYTES,
              })
            );
            const recordBlob = classifySelectedGitBlob(recordSelection, recordBlobAttempt);
            if (!recordBlob.ok) return recordBlob.result;
            const record = classifyCurrentMainRecord(
              locator.value,
              opening.value,
              recordBlob.value
            );
            if (!record.ok) return record.result;

            const ancestryAttempt = yield* Effect.result(
              context.contentWorkspace.isLocalGitAncestor({
                root: locator.value.workspacePath,
                ancestorCommit: record.value.contentCommit,
                descendantCommit: opening.value.headCommit,
              })
            );
            const ancestryFailure = classifyCurrentMainAncestry(ancestryAttempt);
            if (ancestryFailure !== undefined) return ancestryFailure;

            const releaseInputSelection = currentMainReleaseInputSelection(
              opening.value,
              record.value
            );
            const releaseInputRefAttempt = yield* Effect.result(
              context.contentWorkspace.inspectGitRef({
                locator: locator.value.workspacePath,
                remoteSelection: { kind: "All" },
                refName: releaseInputSelection.ref,
              })
            );
            const releaseInputRef = classifySelectedGitRef(
              locator.value,
              releaseInputSelection,
              releaseInputRefAttempt
            );
            if (!releaseInputRef.ok) return releaseInputRef.result;
            const releaseInputBlobAttempt = yield* Effect.result(
              context.contentWorkspace.readGitBlobAtPath({
                root: releaseInputRef.value.root,
                refName: releaseInputSelection.ref,
                commit: releaseInputSelection.commit,
                tree: releaseInputSelection.tree,
                path: releaseInputSelection.path,
                maxBytes: MAX_CURRENT_MAIN_GIT_BLOB_BYTES,
              })
            );
            const releaseInputBlob = classifySelectedGitBlob(
              releaseInputSelection,
              releaseInputBlobAttempt
            );
            if (!releaseInputBlob.ok) return releaseInputBlob.result;
            const releaseInputFailure = classifyCurrentMainReleaseInput(
              record.value,
              releaseInputBlob.value
            );
            if (releaseInputFailure !== undefined) return releaseInputFailure;

            const closingAttempt = yield* Effect.result(
              context.contentWorkspace.inspectGitRef({
                locator: locator.value.workspacePath,
                remoteSelection: { kind: "All" },
                refName: CURRENT_MAIN_SELECTION_REF,
              })
            );
            const closing = classifyCurrentMainInspection(locator.value, closingAttempt);
            if (!closing.ok) return closing.result;
            const finished = finishCurrentMainSelection(
              opening.value,
              closing.value,
              record.value.record
            );
            return finished.kind === "CURRENT_ELIGIBLE"
              ? Object.freeze({ ...finished, main: opening.value })
              : finished;
          });
          if (currentMain.kind !== "CURRENT_ELIGIBLE") {
            return {
              kind: "Rejected" as const,
              issues: Object.freeze([
                providerIssue("SelectionRejected", `${currentMain.kind}: ${currentMain.reason}`),
              ]),
            };
          }

          const channel = classifySelectedContentChannelSelection(
            canonicalRequest.locator,
            currentMain.selection
          );
          if (!channel.ok) return providerSelectionResolution(channel.result);
          const channelOpeningAttempt = yield* Effect.result(
            context.contentWorkspace.inspectGitRef({
              locator: canonicalRequest.locator.workspacePath,
              remoteSelection: { kind: "All" },
              refName: channel.value.sourceRef,
            })
          );
          const channelOpening = classifySelectedContentChannelAnchor(
            channel.value,
            channelOpeningAttempt
          );
          if (!channelOpening.ok) return providerSelectionResolution(channelOpening.result);

          const treeAttempt = yield* Effect.result(
            context.contentWorkspace.readGitTree({
              root: channelOpening.value.observation.root,
              tree: channelOpening.value.observation.tree,
              objectFormat: channelOpening.value.observation.objectFormat,
              paths: CHANNEL_SELECTED_CONTENT_PATHS,
              maxEntries: MAX_SELECTED_CONTENT_TREE_ENTRIES,
              maxBytes: MAX_SELECTED_CONTENT_TREE_BYTES,
            })
          );
          const tree = classifySelectedContentChannelTree(channelOpening.value, treeAttempt);
          if (!tree.ok) return providerSelectionResolution(tree.result);

          const channelReleaseInputAttempt = yield* Effect.result(
            context.contentWorkspace.readGitBlob({
              root: tree.value.observation.root,
              blob: tree.value.releaseInputEntry.objectId,
              objectFormat: tree.value.observation.objectFormat,
              maxBytes: MAX_SELECTED_CONTENT_RELEASE_INPUT_BYTES,
            })
          );
          const channelReleaseInput = classifySelectedContentChannelReleaseInput(
            channel.value,
            tree.value,
            channelReleaseInputAttempt
          );
          if (!channelReleaseInput.ok) {
            return providerSelectionResolution(channelReleaseInput.result);
          }

          const manifestBytes = new Map<ReleaseRelativePath, Uint8Array>();
          for (const path of NATIVE_MARKETPLACE_MANIFESTS) {
            const selectedManifest = selectSelectedContentChannelManifestEntry(
              channelReleaseInput.value,
              path
            );
            if (!selectedManifest.ok) {
              return providerSelectionResolution(selectedManifest.result);
            }
            const entry = selectedManifest.value;
            const manifestAttempt = yield* Effect.result(
              context.contentWorkspace.readGitBlob({
                root: tree.value.observation.root,
                blob: entry.objectId,
                objectFormat: tree.value.observation.objectFormat,
                maxBytes: MAX_NATIVE_MARKETPLACE_MANIFEST_BYTES,
              })
            );
            const manifest = classifySelectedContentManifestBlob(path, manifestAttempt);
            if (!manifest.ok) return providerSelectionResolution(manifest.result);
            manifestBytes.set(path, manifest.value);
          }
          const marketplaceIssue = validateSelectedNativeMarketplaces(
            channelReleaseInput.value.releaseInput,
            manifestBytes
          );
          if (marketplaceIssue !== undefined) {
            return providerSelectionResolution(marketplaceIssue);
          }

          const payloadPlan = planSelectedContentChannelPayloadRead(channelReleaseInput.value);
          if (!payloadPlan.ok) return providerSelectionResolution(payloadPlan.result);
          const payloadAttempt = yield* Effect.result(
            context.contentWorkspace.readGitBlobs({
              root: payloadPlan.value.observation.root,
              blobs: payloadPlan.value.blobs,
              objectFormat: payloadPlan.value.observation.objectFormat,
              maxBlobs: MAX_SELECTED_CONTENT_TREE_ENTRIES,
              maxBlobBytes: MAX_SELECTED_CONTENT_MEMBER_PAYLOAD_BYTES,
              maxTotalBytes: MAX_RELEASE_SET_PAYLOAD_BYTES,
            })
          );
          const payloads = classifySelectedContentChannelPayloads(
            payloadPlan.value,
            payloadAttempt
          );
          if (!payloads.ok) return providerSelectionResolution(payloads.result);

          const derivation = deriveReleaseSelection(
            {
              repositoryIdentity: channel.value.sourceRepositoryIdentity,
              sourceCommit: channel.value.contentCommit,
              sourceTree: channel.value.contentTree,
              releaseInput: payloads.value.releaseInput,
              payloads: payloads.value.payloads,
            },
            { kind: "complete-set" }
          );
          if (!derivation.ok) {
            return providerSelectionResolution(
              selectedContentFromReleaseDerivationFailure(derivation.failure)
            );
          }
          const constructed = providerSelectionResolution(
            constructSelectedContent({
              derivation: derivation.value,
              selectionKind: "complete-set",
              marketplace: Object.freeze({
                identity: channel.value.contentAuthority,
                source: Object.freeze({
                  kind: "git",
                  repositoryUrl: channel.value.sourceRepositoryUrl,
                  revision: nativeMarketplaceRevision(channel.value.sourceRef),
                  sparsePaths: [...CHANNEL_NATIVE_MARKETPLACE_SPARSE_PATHS],
                }),
              }),
            })
          );
          if (constructed.kind === "Rejected") return constructed;

          const channelClosingAttempt = yield* Effect.result(
            context.contentWorkspace.inspectGitRef({
              locator: canonicalRequest.locator.workspacePath,
              remoteSelection: { kind: "All" },
              refName: channel.value.sourceRef,
            })
          );
          const channelClosing = classifyClosingSelectedContentChannel(
            channelOpening.value,
            channelClosingAttempt
          );
          if (!channelClosing.ok) return providerSelectionResolution(channelClosing.result);

          const root = channelOpening.value.observation.root;
          const marketplaceRevisionProof = yield* Effect.cached(
            claudeFromRef === undefined
              ? context.contentWorkspace
                  .readGitBlobAtPath({
                    root,
                    refName: channel.value.sourceRef,
                    commit: channel.value.contentCommit,
                    tree: channel.value.contentTree,
                    path: CURRENT_MAIN_V3_RECORD_PATH,
                    maxBytes: MAX_CURRENT_MAIN_V3_RECORD_BYTES,
                  })
                  .pipe(
                    Effect.result,
                    Effect.map((attempt) =>
                      previousNativeMarketplaceRevision(channel.value, attempt)
                    )
                  )
              : proveClaudeMarketplaceRevision(
                  locator.value,
                  currentMain.main,
                  root,
                  channel.value,
                  claudeFromRef
                )
          );
          return Object.freeze({
            ...constructed,
            sourceRepositoryUrl: channel.value.sourceRepositoryUrl,
            sourceRef: channel.value.sourceRef,
            marketplaceRevisionProof,
          });
        });

  const selected = yield* selectChannel();
  if (selected.kind === "Rejected") {
    return finishPreflight(null, rejectedTargets(canonicalRequest.targets, selected.issues));
  }
  const pinnedSelectionPin = selectedContentPin(selected.content);
  if (
    canonicalRequest.expectedSelectionPin !== undefined &&
    pinnedSelectionPin !== canonicalRequest.expectedSelectionPin
  ) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      sourceChangedTargets(
        canonicalRequest.targets,
        `Reviewed current-main selection pin ${pinnedSelectionPin ?? "none"} does not match expected ${canonicalRequest.expectedSelectionPin}.`
      )
    );
  }

  const { localTargets, remoteGroups } = partitionProviderTargetsByLocation(
    canonicalRequest.targets
  );
  if (remoteGroups.length > 0 && pinnedSelectionPin === undefined) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      rejectedTargets(canonicalRequest.targets, [
        providerIssue(
          "SelectionRejected",
          "Current-main selection did not produce a selection pin for remote locations."
        ),
      ])
    );
  }

  type RemoteGroupPreview = Readonly<{
    group: RemoteSshTargetGroup;
    previews: readonly ProviderSyncPreviewTarget[];
  }>;

  const observeRemoteGroups = (
    content: SelectedContent
  ): Effect.Effect<readonly RemoteGroupPreview[]> => {
    const selection = selectedContentObservation(content);
    const expectedPin = selection.selectionPin;
    return remoteGroups.length === 0 || expectedPin === undefined
      ? Effect.succeed(Object.freeze([]))
      : Effect.forEach(
          remoteGroups,
          (group) =>
            Effect.gen(function* () {
              const request = remotePreviewRequest(
                group,
                selection,
                expectedPin,
                dryRun,
                claudeFromRef
              );
              const facts = yield* dispatchRemote(request);
              const observed = remotePreviewTargets(
                facts,
                request,
                group,
                selection,
                expectedPin,
                dryRun
              );
              // The outer request owns preview-only fact visibility.
              const previews = dryRun
                ? observed
                : Object.freeze(
                    observed.map((preview) =>
                      Object.freeze({
                        ...preview,
                        facts: Object.freeze(
                          preview.facts.filter(
                            (fact) => fact.kind !== "codex-local-catalog-sources-missing"
                          )
                        ),
                      })
                    )
                  );
              return Object.freeze({ group, previews });
            }),
          { concurrency: 1 }
        ).pipe(Effect.map((groups) => Object.freeze(groups)));
  };

  const groupPreflightEntries = (
    localAssessments: readonly (
      | NativeAvailableTargetAssessment
      | NativeUnavailableTargetAssessment
    )[],
    remotePreviews: readonly RemoteGroupPreview[]
  ) =>
    Object.freeze([
      ...localAssessments.map((assessment) =>
        Object.freeze({
          target: assessment.target,
          classification: assessment.failed
            ? ("Failed" as const)
            : assessment.collision
              ? ("Blocked" as const)
              : assessment.needsMutation
                ? ("Planned" as const)
                : ("Converged" as const),
          facts: assessment.facts,
          issues: assessment.issues,
        })
      ),
      ...remotePreviews.flatMap((group) =>
        group.previews.map((preview) =>
          Object.freeze({
            target: preview.target,
            classification: preview.classification,
            facts: preview.facts,
            issues: preview.issues,
          })
        )
      ),
    ]);

  const groupConvergedTargets = (
    localAssessments: readonly NativeAvailableTargetAssessment[],
    remotePreviews: readonly RemoteGroupPreview[]
  ) =>
    Object.freeze([
      ...localAssessments.map(convergedMutationTargetResult),
      ...remotePreviews.flatMap((group) =>
        group.previews.map((preview) =>
          Object.freeze({
            target: preview.target,
            classification: "Converged" as const,
            operations: Object.freeze([]),
            facts: preview.facts,
            issues: preview.issues,
          })
        )
      ),
    ]);

  const initialObservations =
    localTargets.length === 0
      ? Object.freeze([])
      : yield* observeTargets(selected.content, localTargets, selected.marketplaceRevisionProof);
  const initialAssessments = checkPreservation(
    Object.freeze(initialObservations.map((observation) => observation.assessment))
  );
  const observedHome = discoveryScope?.observation?.codexHome;
  if (observedHome !== undefined) {
    const assessment = initialAssessments.find(
      ({ target }) => target.provider === "codex" && target.home === observedHome
    );
    if (assessment?.kind === "Available") {
      for (const plugin of assessment.inventory.plugins) {
        if (plugin.installed) installedPluginIds.add(plugin.selector);
      }
    }
  }
  const initialRemotePreviews = yield* observeRemoteGroups(selected.content);
  const initialGroupEntries = groupPreflightEntries(initialAssessments, initialRemotePreviews);
  if (
    hasBlockingAssessment(initialAssessments) ||
    initialRemotePreviews.some((group) =>
      group.previews.some(
        (preview) =>
          preview.classification === "Blocked" ||
          preview.classification === "Failed" ||
          preview.classification === "NotAttempted"
      )
    )
  ) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      remoteGroups.length === 0
        ? blockedTargetResults(initialAssessments)
        : blockedGroupPreflightTargets(initialGroupEntries)
    );
  }
  if (
    allTargetsConverged(initialAssessments) &&
    initialRemotePreviews.every((group) =>
      group.previews.every((preview) => preview.classification === "Converged")
    )
  ) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      groupConvergedTargets(initialAssessments, initialRemotePreviews),
      selected.content,
      initialAssessments
    );
  }

  const revalidated = yield* selectChannel();
  if (
    revalidated.kind === "Rejected" ||
    !sameSelectedContent(selected.content, revalidated.content)
  ) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      sourceChangedTargets(canonicalRequest.targets)
    );
  }
  if (
    planOnly &&
    claudeFromRef !== undefined &&
    initialObservations.some(
      (observation) =>
        observation.kind === "Available" &&
        observation.claudeMarketplaceAdd?.authorizedPreviousRevision === claudeFromRef
    ) &&
    (yield* revalidated.marketplaceRevisionProof) !== claudeFromRef
  ) {
    return finishPreflight(
      selectedContentObservation(selected.content),
      sourceChangedTargets(
        canonicalRequest.targets,
        "Reviewed Claude selector history could not be revalidated."
      )
    );
  }

  // Neither preview nor apply preparation issues mutation commands. Each target
  // was observed under the initial selection, and revalidation above confirmed that
  // selection did not change during those observations. Repeating target observation
  // in either mode adds no distinct freshness guarantee. Mutating sync keeps the
  // final all-target preflight immediately before the first write to recheck mutable
  // local and remote state and retain fresh sessions for mutation.
  const finalObservations = planOnly
    ? initialObservations
    : localTargets.length === 0
      ? Object.freeze([])
      : yield* observeTargets(
          revalidated.content,
          localTargets,
          revalidated.marketplaceRevisionProof,
          initialAssessments
        );
  const finalAssessments = checkPreservation(
    Object.freeze(finalObservations.map((observation) => observation.assessment))
  );
  const finalRemotePreviews = planOnly
    ? initialRemotePreviews
    : (yield* observeRemoteGroups(revalidated.content)).map(({ group, previews }, index) =>
        Object.freeze({
          group,
          previews: revalidateRemoteCodexDisabledPreservation(
            initialRemotePreviews[index]?.previews ?? [],
            previews
          ),
        })
      );
  const finalGroupEntries = groupPreflightEntries(finalAssessments, finalRemotePreviews);
  const selection = selectedContentObservation(revalidated.content);
  if (
    hasBlockingAssessment(finalAssessments) ||
    finalRemotePreviews.some((group) =>
      group.previews.some(
        (preview) =>
          preview.classification === "Blocked" ||
          preview.classification === "Failed" ||
          preview.classification === "NotAttempted"
      )
    )
  ) {
    return finishPreflight(
      selection,
      remoteGroups.length === 0
        ? blockedTargetResults(finalAssessments)
        : blockedGroupPreflightTargets(finalGroupEntries)
    );
  }
  if (
    allTargetsConverged(finalAssessments) &&
    finalRemotePreviews.every((group) =>
      group.previews.every((preview) => preview.classification === "Converged")
    )
  ) {
    return finishPreflight(
      selection,
      groupConvergedTargets(finalAssessments, finalRemotePreviews),
      revalidated.content,
      finalAssessments
    );
  }
  const remoteAttempt = yield* Effect.result(
    context.versionedContent.observeRemote({
      repositoryIdentity: revalidated.sourceRepositoryUrl,
      refName: revalidated.sourceRef,
      sourcePath: "",
      maxEntries: MAX_VERSIONED_CONTENT_ENTRIES,
    })
  );
  if (
    Result.isFailure(remoteAttempt) ||
    remoteAttempt.success.commit !== revalidated.content.sourceCommit ||
    remoteAttempt.success.tree !== revalidated.content.sourceTree
  ) {
    const targets = sourceChangedTargets(
      canonicalRequest.targets,
      Result.isFailure(remoteAttempt)
        ? `Native marketplace source could not be revalidated immediately before mutation: ${remoteAttempt.failure.detail}`
        : "Native marketplace tag no longer resolves to the selected commit and tree."
    );
    return finishPreflight(selection, targets);
  }
  const plannedTargets = finalObservations.map((observation) => ({
    observation,
    plan:
      observation.kind === "Available" && observation.assessment.needsMutation
        ? planNativeTargetMutation(revalidated.content, observation.assessment, nativePolicy)
        : Object.freeze([]),
  }));
  if (planOnly) {
    return syncPreviewResult(
      selection,
      Object.freeze([
        ...plannedTargets.map(
          ({ observation, plan }): ProviderSyncPreviewTarget =>
            observation.kind === "Available"
              ? withPreparedPreservation(
                  previewNativeTargetPlan(revalidated.content, observation.assessment, plan),
                  observation.assessment
                )
              : {
                  target: observation.assessment.target,
                  classification: "Failed",
                  operations: [],
                  plannedSteps: [],
                  facts: observation.assessment.facts,
                  issues: observation.assessment.issues,
                }
        ),
        ...finalRemotePreviews.flatMap((group) => group.previews),
      ]),
      discoveryScope,
      revalidated.content
    );
  }
  const targets = yield* Effect.gen(function* () {
    const results: ProviderMutationTargetResult[] = [];
    let halted = false;
    for (const [index, { observation, plan }] of plannedTargets.entries()) {
      if (observation.kind === "Unavailable") {
        results.push(
          failedMutationTarget(
            observation.assessment,
            Object.freeze([]),
            observation.assessment.facts,
            observation.assessment.issues
          )
        );
        results.push(
          ...notAttemptedAfterMutation(
            finalObservations.slice(index + 1).map((remaining) => remaining.assessment)
          )
        );
        halted = true;
        break;
      }
      if (!observation.assessment.needsMutation) {
        results.push(convergedMutationTargetResult(observation.assessment));
        continue;
      }
      const result = yield* mutateTarget(revalidated.content, observation, plan);
      results.push(result);
      if (result.classification === "Failed" || result.classification === "Uncertain") {
        results.push(
          ...notAttemptedAfterMutation(
            finalObservations.slice(index + 1).map((remaining) => remaining.assessment)
          )
        );
        halted = true;
        break;
      }
    }
    // Remote previews exist only for a pinned selection; an absent pin leaves nothing to apply.
    const selectionPin = selection.selectionPin;
    for (const [groupIndex, { group, previews }] of finalRemotePreviews.entries()) {
      if (halted || selectionPin === undefined) {
        results.push(...notAttemptedRemoteTargets(group.targets));
        continue;
      }
      const applyRequest = remoteApplyRequest(
        group,
        previews,
        selection,
        selectionPin,
        claudeFromRef
      );
      const applyFacts =
        applyRequest === undefined ? undefined : yield* dispatchRemote(applyRequest);
      const applied = remoteApplyTargets(
        applyFacts,
        applyRequest,
        group,
        previews,
        selection,
        selectionPin
      );
      results.push(...applied);
      if (
        applied.some(
          (entry) =>
            entry.classification === "Failed" ||
            entry.classification === "Uncertain" ||
            entry.classification === "Blocked" ||
            entry.classification === "NotAttempted"
        )
      ) {
        for (const remaining of finalRemotePreviews.slice(groupIndex + 1)) {
          results.push(...notAttemptedRemoteTargets(remaining.group.targets));
        }
        break;
      }
    }
    return Object.freeze(results);
  });
  yield* checkCancellation;
  return {
    operation: "sync",
    classification: mutationClassification(targets),
    selection,
    targets,
    issues: collectTargetIssues(targets),
  } satisfies ProviderAppliedSyncResult;
});
