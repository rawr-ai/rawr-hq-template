# Native Filesystem Provider

Acquire only `NodeFileSystem.layer` and `NodePath.layer` once per process.
Return the frozen filesystem and path pair. Both capabilities are stateless
in the pinned version, so provider release is a no-op. Each operation owns
its file handles and closes them on success, failure or interruption.

Never run a terminal or create an additional ManagedRuntime here. Import
runtime authoring from public SDK subpaths. The application distribution
must leave that SDK external.
