## 1. Qualify the cache inputs

- [x] 1.1 Reproduce the installed stale pass using a changed SDK patch.
- [x] 1.2 Isolate the workspace dependency edit and verify which policies actually read the manifest.
- [x] 1.3 Compare Nx selection and hashing with a local override, nested SDK, root-only edit and direct reader.

## 2. Infer and verify one runtime input set

- [x] 2.1 Share the install inputs between target inference and graph verification, including patch and configuration files.
- [x] 2.2 Project the registry lock only under supported resolution and affected settings. Keep uncertain evaluators fresh.
- [x] 2.3 Cover both lock formats and the conservative paths in the CLI tests. Document the install assumptions.
- [x] 2.4 Observe selected installed policy assets alongside local assets. Test a check between editing and installing an SDK patch.

## 3. Verify the installed behavior

- [x] 3.1 Run the native Nx cache suite, CLI checks and workspace lint.
- [x] 3.2 Verify with the packed CLI that a rule change invalidates the old pass, repeats the finding and recovers on repair.
- [x] 3.3 Compare selected owners, executions and complete reports for the isolated edge and a mixed change. Compare with fresh execution.
- [x] 3.4 Verify the packed installation, validate this change and run the repository check.
