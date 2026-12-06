import type {
  AncestryInput,
  MaterializeRemoteInput,
  ObserveRemoteInput,
  RemoteContentTree,
} from "@habitat-ai/resource-versioned-content";

import {
  MAX_PAYLOAD_BYTES_PER_MEMBER,
  MAX_PAYLOAD_ENTRIES_PER_MEMBER,
} from "../../../../model/dto/agent-plugin-payload";
import { parseGitCommitId, parseGitTreeId } from "../../../../model/policy/release-identity";
import type { VendorUpdateIssue } from "../dto/vendor-operations";
import type {
  VendorDeclaredSourceObservation,
  VendorUpstreamObservation,
} from "../dto/vendor-workspace";
import { vendorPayloadLayoutIssue } from "./vendor-payload-policy";
import {
  policyFailure,
  policySuccess,
  type VendorPolicyResult,
  vendorIssue,
} from "./vendor-policy-result";
import { vendorPayloadDigest } from "./vendor-record-codec";

/** Builds the bounded read-only query for one declared vendor source. */
export function vendorRemoteQuery(source: VendorDeclaredSourceObservation): ObserveRemoteInput {
  return Object.freeze({
    repositoryIdentity: source.declaration.repositoryIdentity,
    refName: source.declaration.refName,
    sourcePath: source.declaration.sourcePath,
    ...(source.declaration.file === undefined
      ? { maxEntries: MAX_PAYLOAD_ENTRIES_PER_MEMBER }
      : { maxEntries: 1, fileCommit: source.declaration.file.commit }),
  });
}

/** Extends a source observation query with the admitted materialization bound. */
export function vendorMaterializationQuery(
  source: VendorDeclaredSourceObservation
): MaterializeRemoteInput {
  return Object.freeze({
    ...vendorRemoteQuery(source),
    maxBytes: MAX_PAYLOAD_BYTES_PER_MEMBER,
  });
}

/**
 * Validates remote facts and derives the immutable identity used for ancestry
 * classification without acquiring or invoking the versioned-content resource.
 */
export function validateVendorRemote(
  source: VendorDeclaredSourceObservation,
  remote: RemoteContentTree
): VendorPolicyResult<Omit<VendorUpstreamObservation, "ancestry">> {
  if (source.lock === null) {
    return policyFailure(
      vendorIssue("PayloadMismatch", "Vendor lock is unavailable.", source.declaration.sourceId)
    );
  }
  const invalid = remoteIssue(source, remote);
  if (invalid !== undefined) return policyFailure(invalid);
  const sourceCommit = parseGitCommitId(remote.commit);
  const sourceTree = parseGitTreeId(remote.tree);
  if (!sourceCommit.ok || !sourceTree.ok) {
    return policyFailure(
      vendorIssue(
        "UnsupportedLayout",
        "Observed upstream Git identity is not canonical.",
        source.declaration.sourceId
      )
    );
  }
  const file = source.declaration.file;
  const observedLatest = file === undefined ? undefined : fileTipIdentity(remote);
  if (file !== undefined && observedLatest === undefined) {
    return policyFailure(
      vendorIssue(
        "UnsupportedLayout",
        "Observed branch tip did not identify the selected regular file.",
        source.declaration.sourceId
      )
    );
  }
  return policySuccess(
    Object.freeze({
      remote: freezeRemote(remote),
      identity: Object.freeze({
        repositoryIdentity: remote.repositoryIdentity,
        refName: remote.refName,
        sourceCommit: sourceCommit.value,
        sourceTree: sourceTree.value,
        ...(file === undefined ? {} : { sourceBlob: file.blob }),
        payloadDigest: vendorPayloadDigest(remote.entries),
      }),
      ...(observedLatest === undefined ? {} : { observedLatest }),
    })
  );
}

/** Returns the exact ancestry query, or `null` when the admitted commit is current. */
export function vendorAncestryQuery(
  source: VendorDeclaredSourceObservation,
  identity: VendorUpstreamObservation["identity"]
): AncestryInput | null {
  if (source.lock === null || identity.sourceCommit === source.lock.admitted.sourceCommit)
    return null;
  return Object.freeze({
    repositoryIdentity: source.declaration.repositoryIdentity,
    refName: source.declaration.refName,
    ancestorCommit: source.lock.admitted.sourceCommit,
    descendantCommit: identity.sourceCommit,
  });
}

/** Classifies validated remote facts after the resource reports ancestry. */
export function createVendorUpstreamObservation(
  observed: Omit<VendorUpstreamObservation, "ancestry">,
  isAncestor: boolean | null
): VendorUpstreamObservation {
  return Object.freeze({
    ...observed,
    ancestry: isAncestor === null ? "same" : isAncestor ? "fast-forward" : "diverged",
  });
}

function fileTipIdentity(remote: RemoteContentTree): VendorUpstreamObservation["observedLatest"] {
  const tip = remote.refTip;
  if (tip === undefined || tip.file.path !== remote.sourcePath) return undefined;
  const sourceCommit = parseGitCommitId(tip.commit);
  const sourceTree = parseGitTreeId(tip.tree);
  if (!sourceCommit.ok || !sourceTree.ok) return undefined;
  return Object.freeze({
    repositoryIdentity: remote.repositoryIdentity,
    refName: remote.refName,
    sourceCommit: sourceCommit.value,
    sourceTree: sourceTree.value,
    sourceBlob: tip.file.blob,
    payloadDigest: vendorPayloadDigest([tip.file]),
  });
}

function remoteIssue(
  source: VendorDeclaredSourceObservation,
  remote: RemoteContentTree
): VendorUpdateIssue | undefined {
  const sourceId = source.declaration.sourceId;
  if (remote.repositoryIdentity !== source.declaration.repositoryIdentity) {
    return vendorIssue(
      "WrongRepository",
      "Observed upstream repository differs from its declaration.",
      sourceId
    );
  }
  if (remote.refName !== source.declaration.refName) {
    return vendorIssue("WrongRef", "Observed upstream ref differs from its declaration.", sourceId);
  }
  if (remote.sourcePath !== source.declaration.sourcePath) {
    return vendorIssue(
      "UnsupportedLayout",
      "Observed upstream source path differs from its declaration.",
      sourceId
    );
  }
  const file = source.declaration.file;
  const layoutIssue = vendorPayloadLayoutIssue(
    remote.entries,
    file === undefined ? undefined : source.declaration.sourcePath
  );
  if (layoutIssue !== undefined) return vendorIssue("UnsupportedLayout", layoutIssue, sourceId);
  if (
    file !== undefined &&
    (remote.commit !== file.commit || remote.entries[0]?.blob !== file.blob)
  ) {
    return vendorIssue(
      "PayloadMismatch",
      "Observed upstream file differs from its reviewed commit or blob.",
      sourceId
    );
  }
  return undefined;
}

function freezeRemote(remote: RemoteContentTree): RemoteContentTree {
  return Object.freeze({
    repositoryIdentity: remote.repositoryIdentity,
    refName: remote.refName,
    sourcePath: remote.sourcePath,
    commit: remote.commit,
    tree: remote.tree,
    objectFormat: remote.objectFormat,
    entries: Object.freeze(
      remote.entries.map((entry) =>
        Object.freeze({
          path: entry.path,
          mode: entry.mode,
          blob: entry.blob,
        })
      )
    ),
  });
}
