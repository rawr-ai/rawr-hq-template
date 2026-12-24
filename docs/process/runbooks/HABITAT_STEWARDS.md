# Habitat stewards

This runbook is canonical for commissioning Habitat's repository-local stewards.
Use the [platform authority router](../../../.agents/skills/habitat-platform-authority/SKILL.md)
to identify the decision owner and the governing sources. Each steward returns
a bounded judgment or an accepted implementation slice to that owner. The
workstream director coordinates those handoffs. A chat title, model, Agent Bus
address, and native role each identify a different part of the setup.

## Choose by decision

Use the `habitat-` prefix on either native host. Pick one primary role and
send a disputed claim to a second role when independent judgment is needed.

| Role | Commission |
| --- | --- |
| `platform-judgment` | Compare native composition with the proposed Habitat guarantee. Identify which composition facts an app authors, derives, or owns downstream. |
| `designer` | Determine the topology and relations of a justified kind, along with the enforcing owner and the repair destination. |
| `engineer` | Implement and prove an accepted structural slice, topology migration, or repair while preserving the required behavior. |
| `resource-contract` | Define the external capability a consumer needs and who owns its binding, lifetime, and guarantees. Trace implementation and data custody to their own owners. |
| `native-runtime` | Identify the pinned Effect, oRPC, Elysia, or Inngest mechanism and distinguish its observed behavior from a proposed platform guarantee. |
| `realization` | Trace what the selected app provisions, mounts, observes, and settles on the specified host. Name the evidence needed for readiness or rollback claims. |
| `author-experience` | Decide what authors should declare and what Habitat should infer or provide. Compare a first task and a change through the public SDK, CLI or generated files. Use a packed or released artifact for claims about an installed consumer. |
| `evidence` | Reconcile the original statement, owner disposition, implementation, and observed result. Identify any disputed claim or missing receipt. |
| `test-design` | Design or independently review an oracle that rejects a plausible wrong answer and admits the justified behavior. |
| `steward-design` | Determine whether a recurring judgment needs a different commission, a consult, or a new or revised role. |

Use the [Nx workflow](../NX_AGENT_WORKFLOW.md) for project and target truth and
the [Graphite workflow](../GRAPHITE.md) for delivery. Consult the exact host or
provider for MCP projection, deployment, and other native mechanics. The
[generic workstream roles](../WORKSTREAMS.md) own opening, proof accounting,
and closure. Consider a new standing role after repeated commissions show a
distinct owner, evidence source, or failure mode the existing roles miss.

## Commission and hand off

Give the role the decision, accountable owner, candidate revision, permitted
sources and actions, affected consumer, observable acceptance, and stop
condition. Ask for source locators, checks actually run, results still needed,
and the owner of any unresolved decision. A refresh should compare the role
with its closest alternative on a case where the distinction could change the
outcome.

On a cross-host workstream, name the accountable lead and independent reviewer
or challenger, and agree on the permitted inputs, return artifact, and exit
condition. A Bus-enabled parent joins Agent Bus under its own identity and
relays commissions and findings for restricted nested agents. A nested agent
cannot join on the parent's behalf. Verify the topic
subscription, directory concern, and acceptance of the commission separately.
Use the workstream's agreed channel for decisions and handoff. Keep credentials
out of messages. Record the owner's disposition and the evidence needed for any
hold. At retirement, withdraw the current bulletin, update the directory at
its observed revision, and have members rotate their own subscriptions.

When a decision depends on native mechanics, compare the resolved dependency
and actual consuming path with the current upstream candidate. Record each
version and its relevant exports, compatibility requirements, and stability.
Use the same consumer task for both where possible, including relevant typed
failures, wire compatibility, and lifecycle guarantees. Name what each result
supports and who owns any necessary correction to a skill or document.

## Native configuration

The ten [Codex TOMLs](../../../.codex/agents) own the shared role instructions.
The [renderer](../../../.claude/render-habitat-agents.ts) supplies deliberate
Claude Code model, effort, and tool settings and writes the ten
[Claude project agents](../../../.claude/agents). Codex role files select
the model and effort. [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
inherit the parent session’s permissions. Set any required sandbox at the
parent. Verify the available model on each host before assigning a review.

| Claude role | Model | Requested effort |
| --- | --- | --- |
| `platform-judgment`, `steward-design` | `claude-fable-5-2` | `xhigh` |
| `designer`, `resource-contract`, `realization`, `test-design` | `claude-opus-5-6` | `xhigh` |
| `evidence` | `claude-opus-5-6` | `max` |
| `author-experience` | `claude-opus-5-6` | `high` |
| `engineer`, `native-runtime` | `claude-sonnet-5-6` | `high` |

Each Claude role declares `Read`, `Grep`, and `Glob`. The engineer also
declares `Edit`, `Write`, and `Bash` for the accepted slice. Native runtime
and author experience add `WebFetch` for exact upstream references. Test
design declares `cognition:testing-design` as the single preloaded skill.
Enforce the commission's permissions with the host and verify them where they
matter. When a role lacks shell or skill access, the commissioner supplies the
relevant precollected Nx project and target output, native runtime receipts, and
locators for governing skill sources. Include the revision, versions, commands,
and results needed to evaluate the claim.

### Select a Gemini collaborator

For an Antigravity commission, run `agy models` on the intended host and pass
the exact ID with `agy --model <id>`. Choose by the work the agent will do.

| Assignment | Model |
| --- | --- |
| Bounded work with a direct check | `gemini-helium-high` |
| Demanding implementation, performance work or synthesis | `gemini-4-neon-high` |
| Sustained investigation or review | `gemini-4-carbon-high` |

Keep the role, scope and handoff intact when a model changes. Finish active
work before switching a standing session. If a required model is missing,
report the host and requested ID. The model list establishes availability.
Check the turn record separately to confirm which model answered.

### Render and activate

Use Bun **1.5.0**, the pin in [package.json](../../../package.json). The renderer
keeps a blank line between the YAML header and the role instructions across
TOML parser versions. Run these commands from the repository root.

```sh
bun --version
bun .claude/render-habitat-agents.ts
bun .claude/render-habitat-agents.ts --check
bun test ./.claude/render-habitat-agents.test.ts
```

The required PR check runs the parity check and renderer tests through
`habitat:verify` when either role tree, the renderer, or its test changes.

Start a fresh native session in the checkout. On Codex commission the
named agent type with a self-contained brief and no inherited history. If
Codex CLI project discovery misses the names, register the checked-in files
for that invocation from the repository root in a POSIX shell:

```sh
(
  set --
  for file in "$PWD"/.codex/agents/habitat-*.toml; do
    name=${file##*/}
    set -- "$@" -c "agents.${name%.toml}.config_file=\"$file\""
  done
  codex "$@"
)
```

On Claude, select the named project agent. For a main-session commission,
request effort explicitly, for example
`claude --agent habitat-evidence --effort max`. For a test-design commission
that requires the preloaded skill, start a thin Claude parent in the checkout
and use its Agent tool with `subagent_type: habitat-test-design`. Qualify skill
loading on this nested route. Verify a skill's actual use separately when it
is explicitly requested or read from its source in a commission.

### Verify the role and the judgment

For an authoring review, give `habitat-author-experience` a task and a change
in intent. For example, the [calendar](../../../packages/core/sdk/README.md#select-a-reader-or-a-writer)
gains a second audience with a different set of tools. Then try the
[service that checks the caller](../../../packages/core/sdk/test/fixtures/mcp-runtime.ts).
Two callers use the same process and tool at once. Only one has permission
to perform the private operation. Ask what an author should write, which
fact each step supplies and what would break if a step disappeared. Check
[caller permissions](../../system/plugin-invocation.md) and the contents of
each build separately. Keep the expected answer for comparison after the
review. The Director decides which changes to adopt.

Use a bounded case with a plausible wrong answer. Check source and projection
parity, discovery of the exact role, execution by that role, and the quality of
its verdict. Treat these as separate observations. Record the requested model
and effort and any observed provider model evidence. Attribute nested evidence
to the child execution. A parent's model, tools, or effort record only
describes the parent. Report effective effort as unknown unless the host
provides evidence for the commissioned execution. Use a verified native route
or record that the role was unavailable.

For independent verification, freeze the candidate and start a fresh
reviewer with the contract and permitted evidence. Keep author history,
expected answers, and the other reviewer's findings outside the reviewer
inputs, including available history and tools. Where an effort level is
required, record what was requested and keep any unmet review gate visible.
