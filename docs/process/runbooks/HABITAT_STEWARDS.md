# Habitat stewards

## Decide who owns the outcome

Start with [Work with standing stewards](https://github.com/rawr-ai/rawr-hq/blob/main/plugins/agents/habitat/skills/steward-design/SKILL.md#work-with-standing-stewards)
in `habitat:steward-design`. Choose the [Habitat peer](#standing-team)
who owns the decision that matters most to the consumer.

**A cached policy check misses a violation.** Give Author Experience the
installed CLI repair. Ask Architecture & Design to test whether force-adding
an ignored file without changing its bytes invalidates both the focused
rule and its owner’s check. For acceptance, the Director verifies that
`bun run check` reports the violation and passes after repair.

## Standing team

Use the [platform authority router](../../../.agents/skills/habitat-platform-authority/SKILL.md)
to find the governing sources. The links below are the full role prompts.

| Habitat Desktop thread | Decision to give this peer | Example |
| --- | --- | --- |
| [Team: Habitat Architecture & Design](../../../.codex/agents/habitat-architecture-design.toml) | What should Habitat guarantee, why, and where does it belong? | Decide whether a repeated app convention deserves a platform relationship or law. |
| [Team: Habitat Author Experience](../../../.codex/agents/habitat-author-experience.toml) | What should an author need to know, declare, change and debug? | Take a generator change through the next real edit, diagnostics and migration. |
| [Team: Habitat SDK & Runtime](../../../.codex/agents/habitat-sdk-runtime.toml) | Does the public contract hold in an installed application throughout its lifetime? | Own a compatibility regression from reproduction through the consumer fix and shutdown checks. |
| [Team: Habitat Platform Skills](../../../.codex/agents/habitat-platform-skills.toml) | Which skill should an agent find and use for this task and project version? | Separate a platform change from an application edit and verify discovery after an upgrade. |

**A calendar gains a second audience.** Author Experience can lead the
whole change. Try the [public example](../../../packages/core/sdk/README.md#select-a-reader-or-a-writer)
and find which choices the author now repeats. If the proposed shortcut
would make tool selection grant access, Architecture & Design traces who
owns that policy. SDK & Runtime checks the [invocation boundary](../../system/plugin-invocation.md)
with two callers of the same selected tool. If the declarations are sound
and calls leak identity, SDK & Runtime leads the repair. Agree on the
handoff with the reproducer and the check that would expose a regression.
A straightforward example correction can stay with Author Experience.

**An agent adds a command to Greeting.** Platform Skills checks which
instructions a fresh agent finds when changing an application and when
changing Habitat’s command generator. If a skill sends both readers to
the generator, Platform Skills repairs that route. If the generated
instructions send the reader there, Author Experience fixes the template.
Platform Skills retries the two requests and changes the selected blueprint
version to check that the route still follows the installed project.
A missing command at runtime with the right declaration goes to SDK & Runtime.

## Start or resume a peer

Find the current holder in the Habitat project and on Agent Bus before
creating a thread. Use the permanent platform checkout for the standing
session and an isolated worktree for an assigned change. Set each Codex
lead to `gpt-6.3-astra` at `high` and verify both in Desktop. Have the thread
read its linked TOML, including `developer_instructions`, and this guide at
the commissioned revision. A Desktop peer can use the same contract as a
native subagent. Verify native discovery and invocation separately below.

Give each peer a distinct address and keep it subscribed to
`#habitat-stewards` between assignments. Use direct messages for questions
and the shared topic for handoffs that affect the team. Reserve `#habitat`
for Director decisions and material handoffs. Give the Director the current
routes. Keep private details and machine-specific identities out of Git.

Confirm the peer can locate its sources, answer a real question, then
respond again when a fact changes. Check the subscription and actual reply
separately. If contact fails, check the existing address, delivery and wake
route. Use a relay where necessary. Before retirement, transfer unique
evidence, unresolved responsibilities and conditions for resuming. Confirm
the successor understands them, have the old holder leave its own address
and archive the superseded thread. Preserve current decisions in the
governing source and Git history. Reachability grants no background work.

A peer may recruit local agents for discovery, implementation or independent
challenge. Use the available model-selection guidance for the task, including
Opus or Neon when appropriate. Give each helper a bounded brief, the relevant
sources and a way to check the result. The peer integrates the work. When
a domain repeatedly needs a different decision, revisit the role itself.

## Create or revise a role

Start with a decision the team got wrong or could not assign. Use
`habitat:steward-design` and `cognition:prompt-design` when available.
Try a better brief or a specialist first. For a durable responsibility,
write the consumer outcome, the choice that demands judgment, the evidence
that could reverse it and the nearest peer's part. Put the trigger and a
near miss in the description. Keep temporary goals and host settings out
of the instructions.

Ask an independent reader to route a real case and a close alternative.
Try a plausible wrong answer and change one fact that should reverse the
decision. Check that the role can reach its sources on each host. Revise
the canonical TOML, renderer routes and tests together, then regenerate
the Claude counterpart. Add a standing thread only when recurring work
justifies an ongoing owner.

## Focused commissions

Use the `habitat-` prefix on either native host. The nine specialists below
can support a lead without a standing thread or an extra approval step.
For a focused authoring review, use the standing Author Experience prompt
with a read-only commission.

| Role | Commission |
| --- | --- |
| `platform-judgment` | Compare native composition with the proposed Habitat guarantee. Identify which composition facts an app authors, derives, or owns downstream. |
| `designer` | Determine the topology and relations of a justified kind, along with the enforcing owner and the repair destination. |
| `engineer` | Implement and prove an accepted structural slice, topology migration, or repair while preserving the required behavior. |
| `resource-contract` | Define the external capability a consumer needs and who owns its binding, lifetime, and guarantees. Trace implementation and data custody to their own owners. |
| `native-runtime` | Identify the pinned Effect, oRPC, Elysia, or Inngest mechanism and distinguish its observed behavior from a proposed platform guarantee. |
| `realization` | Trace what the selected app provisions, mounts, observes, and settles on the specified host. Name the evidence needed for readiness or rollback claims. |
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
hold. When retiring a registered concern, withdraw its bulletin, update the
directory at its observed revision and have members rotate their subscriptions.

When a decision depends on native mechanics, compare the resolved dependency
and actual consuming path with the current upstream candidate. Record each
version and its relevant exports, compatibility requirements, and stability.
Use the same consumer task for both where possible, including relevant typed
failures, wire compatibility, and lifecycle guarantees. Name what each result
supports and who owns any necessary correction to a skill or document.

## Native configuration

The [Codex TOMLs](../../../.codex/agents) own the shared role instructions.
The [renderer](../../../.claude/render-habitat-agents.ts) supplies deliberate
Claude Code model, effort, and tool settings and writes the
[Claude project agents](../../../.claude/agents). Codex role files select
the model and effort. [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
inherit the parent session’s permissions. Set any required sandbox at the
parent. Verify the available model on each host before assigning a review.

| Claude role | Model | Requested effort |
| --- | --- | --- |
| `platform-judgment`, `steward-design` | `claude-fable-5-2` | `xhigh` |
| `designer`, `resource-contract`, `realization`, `test-design` | `claude-opus-5-6` | `xhigh` |
| `evidence` | `claude-opus-5-6` | `max` |
| `architecture-design`, `author-experience`, `sdk-runtime`, `platform-skills` | `claude-opus-5-6` | `high` |
| `engineer`, `native-runtime` | `claude-sonnet-5-6` | `high` |

Each Claude role declares `Read`, `Grep`, and `Glob`. The standing leads
and the engineer also declare `Edit`, `Write` and `Bash` for authorized changes.
The leads and native runtime add `WebFetch` for exact upstream references. Test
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
