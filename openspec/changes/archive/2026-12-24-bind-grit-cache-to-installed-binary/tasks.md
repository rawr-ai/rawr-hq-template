## 1. Identify the evaluator

- [x] 1.1 Share the CLI's Grit locator and pins with a private packaged runtime input.
- [x] 1.2 Project it once per applicable target, including compatibility and owner checks.

## 2. Prove cache behavior

- [x] 2.1 Verify the input union and structure-only isolation with focused tests.
- [x] 2.2 Warm the real installed package, change or remove Grit and observe both owner and focused failures. Restore the original identity.
- [x] 2.3 Prove that repeated observation failures cannot hide a missing evaluator. Check reuse with and without a daemon.
- [x] 2.4 Verify the package, typecheck, lint and run the repository check.
