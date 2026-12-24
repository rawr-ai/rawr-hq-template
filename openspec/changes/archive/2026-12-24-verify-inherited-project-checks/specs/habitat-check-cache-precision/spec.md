## ADDED Requirements

### Requirement: Full checks reuse only eligible successes

In an adopted workspace the full check SHALL accept a cached owner result
only under the effective required check and its declared inputs. A missing
or skipped required evaluation MUST fail the check that would cache it.
The verifier MUST use effective task and evaluation semantics without
parsing terminal output. A native cache hit with unchanged valid inputs
MUST remain usable without rerunning that owner's evaluator.

#### Scenario: Required evaluations have distinct dispositions

- **WHEN** the owner check succeeds under full verification
- **THEN** every expected application has a successful evaluation under
  its declared lane, including a permitted advisory finding
- **AND** only an explicitly reviewed compatibility Grit rule can succeed
  without a match, solely for `no-matched-acquisition-roots`

#### Scenario: The boundary evaluator cannot load its graph

- **WHEN** the boundary task has no usable Nx project graph or graph
  caching is explicitly disabled for its execution
- **THEN** the task fails before Nx can store a passing skipped check
- **AND** restoring normal settings cannot replay a false success for a
  forbidden import
- **AND** an unchanged healthy project can still reuse a verified result

## MODIFIED Requirements

### Requirement: Owner checks preserve one selected execution
Each owner SHALL expose one cacheable `check:policy` target whose inputs are the
ordered union of its focused policy inputs. Its cache identity SHALL also
include its evaluation mode and any reviewed no-match exceptions for that
owner. Execution SHALL perform one owner-selected Habitat check without
scheduling the focused targets.

#### Scenario: Unchanged owner check is inert
- **WHEN** an owner check repeats with identical rule authority, inspected
  corpus, acquisition roots, runtime inputs, mode and exceptions
- **THEN** Nx replays the cached owner result without executing Habitat again

#### Scenario: One focused input invalidates its owner
- **WHEN** any focused policy input for an owner changes
- **THEN** the owner target receives a different Nx cache identity and executes
  one owner-selected Habitat check

#### Scenario: Sibling coverage preserves focused isolation
- **WHEN** one file is outside focused rule A's coverage but inside sibling rule
  B's coverage for the same owner
- **THEN** focused rule A retains its cache identity
- **AND** focused rule B and the owner target receive different cache identities

#### Scenario: A reviewed exception is removed
- **WHEN** an owner has a cached pass for a permitted no-match and only
  that exception is removed
- **THEN** the next check rejects the no-match
- **AND** the change to that permission alone leaves unrelated owners
  eligible for reuse
