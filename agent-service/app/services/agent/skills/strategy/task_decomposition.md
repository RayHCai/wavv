# Task Decomposition

> **TLDR:** How to break down multi-intent queries, orchestrate sub-agents, and chain domain skills for combined tasks.

## When to Activate

- Task type is `combined`
- Task contains multiple distinct sub-questions or requires multiple skill domains
- Task scope requires parallel work streams

## Query Decomposition

Before planning execution, parse the user's request into discrete components:

### Step 1 — Identify Sub-Intents

Break the query into independent questions. Each sub-intent should be answerable on its own.

**Example:** "How does the new TN law fit into our TN net worth return?"
- Sub-intent A: What is the new TN law? (research — external regulatory lookup)
- Sub-intent B: What does our TN net worth return contain? (retrieval — document access)
- Sub-intent C: How does A affect B? (analysis — synthesis of A + B)

### Step 2 — Map Dependencies

Determine which sub-intents can run in parallel vs. which depend on others:

```
Independent:  A and B can run simultaneously
Dependent:    C requires results from both A and B
```

Record the dependency graph in the plan text. This directly drives execution ordering and sub-agent decisions.

### Step 3 — Assign Skills and Budget

For each sub-intent:
1. Which domain skills does it need? (e.g., A needs `research/retrieval`, B needs `tax/document_retrieval`)
2. How much budget does it require? (estimate tool rounds per sub-intent)
3. Does it warrant its own sub-agent? (see criteria below)

## Sub-Agent Orchestration

### When to Spawn Sub-Agents

**Spawn when ALL of these are true:**
- Work streams are genuinely independent (no shared state needed during execution)
- Each stream requires different tool specializations
- Combined budget is sufficient (each sub-agent needs at least 5 tool rounds)
- There are 2+ independent streams that can overlap in time

**Do NOT spawn when:**
- Results from one stream inform queries in another
- The task has a single logical thread that deepens progressively
- Remaining budget is below 15 tool rounds total
- The "parallelism" is just sequential steps disguised as independent work

### Budget Slicing

- Each sub-agent receives ~30% of remaining budget (capped at 50%)
- Reserve at least 20% of total budget for the synthesis/combination step
- Minimums: 5 tool rounds, 3 MCP calls, 5 LLM calls per sub-agent

### Scratch Pad Coordination

- Sub-agent findings are automatically promoted with prefixed keys (e.g., `sub_1.total_revenue`)
- Before synthesis, read the full scratch pad to see what each sub-agent found
- Resolve any contradictions between sub-agent findings before producing output

## Dynamic Skill Discovery

When you encounter a sub-problem you lack methodology for mid-execution:

1. Call `lookup_skill` with a description of what you need
2. The discovered skill is pinned to your system instructions for the rest of execution
3. Use this proactively when your current approach is not working — don't exhaust budget before seeking guidance

## Chaining Pattern

For combined tasks, follow this execution chain:

1. **Decompose** — Parse sub-intents, map dependencies, assign skills
2. **Research** — Gather information for all independent sub-intents (parallel if warranted)
3. **Extract** — Pull specific data points from discovered sources
4. **Analyze** — Cross-reference findings, identify connections between sub-intents
5. **Synthesize** — Produce the final output combining all threads

Each phase should populate the scratch pad progressively. If any phase reveals the decomposition was wrong (e.g., sub-intents are actually dependent), replan rather than forcing the original structure.
