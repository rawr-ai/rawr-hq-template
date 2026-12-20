# Repository Tools

This directory contains repository-local tooling that supports Habitat development and migration work.

## Tool Semantics

- [macOS memory pressure](macos-memory-pressure/README.md) contains the Swift observer and offline recovery checks for macOS. It runs from a temporary build and has no installation step.
- `tools/semantica-workbench/` is the architecture-intelligence workbench for Semantica-backed document extraction, ontology formation, semantic diffing, and report generation.

Generated tool state belongs in ignored repo-local directories such as `.semantica/`, not in sibling repositories.
