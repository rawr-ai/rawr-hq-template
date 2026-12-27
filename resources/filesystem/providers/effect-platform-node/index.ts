import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { Effect, FileSystem, Layer, Path } from "effect";
import { FilesystemRuntimeResource } from "../../runtime.js";
/** Declares stateless Node filesystem capabilities; individual operations own their handles. */
export function defineNodeFilesystemRuntimeProvider() {
  return defineRuntimeProvider({
    id: "filesystem.effect-platform-node",
    title: "Native Node filesystem",
    provides: FilesystemRuntimeResource,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.all({ fileSystem: FileSystem.FileSystem, path: Path.Path }).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
          Effect.map((pair) => Object.freeze(pair))
        ),
        // Capability construction owns no handles; each operation owns its scope.
        release: () => Effect.void,
      }),
  });
}
