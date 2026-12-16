import type {
  ContentWorkspaceFailure,
  ContentWorkspaceResource,
  GitCommitObservation,
  GitObjectFormat,
} from "@habitat-ai/resource-content-workspace";
import { Effect } from "effect";

import type { GitLocator } from "../../../model/dto/current-main-git";
import {
  CURRENT_MAIN_V3_RECORD_PATH,
  CURRENT_MAIN_V3_RELEASE_INPUT_PATH,
  MAX_CURRENT_MAIN_V3_RECORD_BYTES,
} from "../../../model/dto/current-main-record";
import { decodeGitLocator } from "../../../model/policy/current-main-locator";
import { decodeCurrentMainRecord } from "../../../model/policy/current-main-record";
import {
  type CurrentMainRecordBinding,
  classifyCurrentMainRecordBytes,
  classifyCurrentMainReleaseInputBytes,
  exactRepositoryIdentity,
  MAX_CURRENT_MAIN_GIT_BLOB_BYTES,
} from "../../../model/policy/current-main-selection";
import type {
  CurrentMainTransitionInput,
  CurrentMainTransitionRefusal,
} from "../model/dto/current-main-transition";
import {
  selectorDifferences,
  transitionRefusal,
  validateForwardSelector,
} from "../model/policy/current-main-transition";
import { module } from "../module";

const MAX_MERGE_GROUP_FIRST_PARENT_STEPS = 256;
const allRemotes = { kind: "All" } as const;

/**
 * @purpose Verify the exact current-main transition named by a trusted CI event.
 * @capability Consume only the module-curated content-workspace resource.
 * @behavior Verify event parentage and exact tagged selector continuity without writes.
 * @relation The caller supplies fresh event evidence and owns CI admission.
 */
export const currentMainTransition = module.currentMainTransition.effect(function* ({
  context,
  input,
}) {
  const locator = decodeGitLocator(input.locator);
  if (!locator.ok) return transitionRefusal("WRONG_REPOSITORY", locator.reason);
  const result = yield* Effect.result(
    verifyTransition(context.contentWorkspace, locator.value, input.event)
  );
  return result._tag === "Success" ? result.success : result.failure;
});

function verifyTransition(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  event: CurrentMainTransitionInput["event"]
) {
  return Effect.gen(function* () {
    const { eventBaseCommit, currentMainCommit, testedCommit } = event;
    if (eventBaseCommit !== currentMainCommit) {
      return yield* Effect.fail(
        transitionRefusal("STALE_BASE", "The event base differs from independently observed main", [
          { field: "eventBaseCommit", expected: currentMainCommit, observed: eventBaseCommit },
        ])
      );
    }
    if (testedCommit === eventBaseCommit) {
      return yield* Effect.fail(
        transitionRefusal("INVALID_PARENTAGE", "The tested result must follow the event base")
      );
    }
    const base = yield* inspectCommit(resource, locator, eventBaseCommit);
    const tested = yield* inspectCommit(resource, locator, testedCommit, base.objectFormat);
    yield* verifyEventParentage(resource, locator, event, tested);

    const before = yield* readSelector(resource, locator, base);
    const after = yield* readSelector(resource, locator, tested);
    yield* verifyTaggedSelector(resource, locator, base, before);
    const changed = selectorDifferences(before.record, after.record).length !== 0;
    if (changed) {
      const invalid = validateForwardSelector(before.record, after.record);
      if (invalid !== undefined) return yield* Effect.fail(invalid);
      yield* verifyTaggedSelector(resource, locator, tested, after);

      const predecessorBytes = yield* readExactFile(
        resource,
        tested,
        after.contentTree,
        CURRENT_MAIN_V3_RECORD_PATH,
        MAX_CURRENT_MAIN_V3_RECORD_BYTES,
        "INVALID_SELECTOR"
      );
      const predecessor = decodeCurrentMainRecord(predecessorBytes);
      if (typeof predecessor === "string") {
        return yield* Effect.fail(
          transitionRefusal("INVALID_SELECTOR", "The tagged predecessor selector is not canonical")
        );
      }
      const differences = selectorDifferences(before.record, predecessor);
      if (differences.length !== 0) {
        return yield* Effect.fail(
          transitionRefusal(
            "PREDECESSOR_MISMATCH",
            "The new tag must embed the complete selector from the event base",
            differences
          )
        );
      }
      yield* verifyTagBinding(resource, locator, tested, after);
    }
    yield* verifyTagBinding(resource, locator, base, before);
    return {
      kind: changed ? ("TRANSITION_FORWARD" as const) : ("TRANSITION_UNCHANGED" as const),
      eventBaseCommit,
      testedCommit,
      selection: after.record,
    };
  });
}

function verifyEventParentage(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  event: CurrentMainTransitionInput["event"],
  tested: GitCommitObservation
) {
  return Effect.gen(function* () {
    if (event.kind === "pull_request") {
      const expected = [event.eventBaseCommit, event.prHeadCommit];
      if (
        event.eventBaseCommit === event.prHeadCommit ||
        tested.parents.length !== 2 ||
        tested.parents[0] !== expected[0] ||
        tested.parents[1] !== expected[1]
      ) {
        return yield* Effect.fail(
          transitionRefusal(
            "INVALID_PARENTAGE",
            "The tested pull_request merge must have the event base and PR head as its two ordered parents",
            [
              {
                field: "parents",
                expected: expected.join(" "),
                observed: tested.parents.slice(0, 3).join(" "),
              },
            ]
          )
        );
      }
      yield* inspectCommit(resource, locator, event.prHeadCommit, tested.objectFormat);
      return;
    }

    let commit = tested;
    for (let step = 1; step <= MAX_MERGE_GROUP_FIRST_PARENT_STEPS; step += 1) {
      const parent = commit.parents[0];
      if (parent === event.eventBaseCommit) return;
      if (parent === undefined || step === MAX_MERGE_GROUP_FIRST_PARENT_STEPS) break;
      commit = yield* inspectCommit(resource, locator, parent, tested.objectFormat);
    }
    return yield* Effect.fail(
      transitionRefusal(
        "INVALID_PARENTAGE",
        `The event base must occur on the merge_group first-parent chain within ${MAX_MERGE_GROUP_FIRST_PARENT_STEPS} steps`
      )
    );
  });
}

function inspectCommit(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  commit: string,
  objectFormat?: GitObjectFormat
) {
  return Effect.gen(function* () {
    const observed = yield* resource
      .inspectGitCommit({ locator: locator.workspacePath, remoteSelection: allRemotes, commit })
      .pipe(Effect.mapError((failure) => unavailableGit("Exact commit inspection", failure)));
    const wrongRepository = checkRepository(locator, observed);
    if (wrongRepository !== undefined) return yield* Effect.fail(wrongRepository);

    const idLength = observed.objectFormat === "sha1" ? 40 : 64;
    if (
      observed.commit !== commit ||
      (objectFormat !== undefined && observed.objectFormat !== objectFormat) ||
      [observed.commit, observed.tree, ...observed.parents].some(
        (id) => id.length !== idLength || !/^[0-9a-f]+$/u.test(id)
      )
    ) {
      return yield* Effect.fail(
        transitionRefusal("UNAVAILABLE_GIT_EVIDENCE", "Git returned inconsistent commit evidence")
      );
    }
    return observed;
  });
}

function checkRepository(
  locator: GitLocator,
  observed: Pick<GitCommitObservation, "root" | "remoteUrls">
) {
  if (
    observed.root !== locator.workspacePath ||
    exactRepositoryIdentity(observed.remoteUrls, locator.expectedRepositoryIdentity) !==
      locator.expectedRepositoryIdentity
  ) {
    return transitionRefusal(
      "WRONG_REPOSITORY",
      "The exact workspace and its configured remotes must identify the expected repository"
    );
  }
}

function readSelector(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  commit: GitCommitObservation
) {
  return Effect.gen(function* () {
    const bytes = yield* readExactFile(
      resource,
      commit,
      commit.tree,
      CURRENT_MAIN_V3_RECORD_PATH,
      MAX_CURRENT_MAIN_V3_RECORD_BYTES,
      "INVALID_SELECTOR"
    );
    const decoded = classifyCurrentMainRecordBytes(
      locator,
      { repositoryIdentity: locator.expectedRepositoryIdentity, headCommit: commit.commit },
      bytes
    );
    if (!decoded.ok) {
      return yield* Effect.fail(
        transitionRefusal(
          decoded.result.kind === "WRONG_REPOSITORY" ? "WRONG_REPOSITORY" : "INVALID_SELECTOR",
          decoded.result.reason
        )
      );
    }
    return decoded.value;
  });
}

function verifyTaggedSelector(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  host: GitCommitObservation,
  binding: CurrentMainRecordBinding
) {
  return Effect.gen(function* () {
    yield* verifyTagBinding(resource, locator, host, binding);
    const reachable = yield* resource
      .isLocalGitAncestor({
        root: host.root,
        ancestorCommit: binding.contentCommit,
        descendantCommit: host.commit,
      })
      .pipe(Effect.mapError((failure) => unavailableGit("Tagged content ancestry", failure)));
    if (!reachable) {
      return yield* Effect.fail(
        transitionRefusal(
          "INVALID_TAG_BINDING",
          "The tagged content commit must be reachable from the commit containing its selector"
        )
      );
    }

    const bytes = yield* readExactFile(
      resource,
      host,
      binding.contentTree,
      CURRENT_MAIN_V3_RELEASE_INPUT_PATH,
      MAX_CURRENT_MAIN_GIT_BLOB_BYTES,
      "INVALID_RELEASE_INPUT"
    );
    const invalid = classifyCurrentMainReleaseInputBytes(binding, bytes);
    if (invalid !== undefined) {
      return yield* Effect.fail(transitionRefusal("INVALID_RELEASE_INPUT", invalid.reason));
    }
  });
}

function verifyTagBinding(
  resource: ContentWorkspaceResource,
  locator: GitLocator,
  host: GitCommitObservation,
  binding: CurrentMainRecordBinding
) {
  return Effect.gen(function* () {
    const tag = yield* resource
      .inspectGitRef({
        locator: host.root,
        remoteSelection: allRemotes,
        refName: binding.sourceRef,
      })
      .pipe(Effect.mapError((failure) => unavailableGit("Exact source tag inspection", failure)));
    const wrongRepository = checkRepository(locator, tag);
    if (wrongRepository !== undefined) return yield* Effect.fail(wrongRepository);

    const differences = [
      { field: "sourceRef", expected: binding.sourceRef, observed: tag.refName },
      { field: "contentCommit", expected: binding.contentCommit, observed: tag.commit },
      { field: "contentTree", expected: binding.contentTree, observed: tag.tree },
      { field: "objectFormat", expected: host.objectFormat, observed: tag.objectFormat },
    ].filter(({ expected, observed }) => expected !== observed);
    if (differences.length !== 0) {
      return yield* Effect.fail(
        transitionRefusal(
          "INVALID_TAG_BINDING",
          "The source tag differs from its selector",
          differences
        )
      );
    }
  });
}

function readExactFile(
  resource: ContentWorkspaceResource,
  host: GitCommitObservation,
  tree: string,
  path: string,
  maxBytes: number,
  code: "INVALID_SELECTOR" | "INVALID_RELEASE_INPUT"
) {
  return Effect.gen(function* () {
    const entries = yield* resource
      .readGitTree({
        root: host.root,
        tree,
        objectFormat: host.objectFormat,
        paths: [path],
        maxEntries: 1,
        maxBytes: 16 * 1024,
      })
      .pipe(
        Effect.mapError((failure) =>
          transitionRefusal(code, `Cannot read ${path} (${failure.reason})`)
        )
      );
    const entry = entries[0];
    if (entries.length !== 1 || entry?.path !== path) {
      return yield* Effect.fail(transitionRefusal(code, `Expected one regular file at ${path}`));
    }
    return yield* resource
      .readGitBlob({ root: host.root, blob: entry.blob, objectFormat: host.objectFormat, maxBytes })
      .pipe(
        Effect.mapError((failure) =>
          transitionRefusal(code, `Cannot read ${path} (${failure.reason})`)
        )
      );
  });
}

function unavailableGit(
  observation: string,
  failure: ContentWorkspaceFailure
): CurrentMainTransitionRefusal {
  return transitionRefusal("UNAVAILABLE_GIT_EVIDENCE", `${observation} failed (${failure.reason})`);
}
