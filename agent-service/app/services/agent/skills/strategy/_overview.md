# Strategy Skills

> **TLDR:** Intent-aligned methodology skills that layer on top of domain skills. They teach the agent HOW to approach a task type, while domain skills (tax, excel, correspondence) teach WHAT to know.

## When to Load

The planner selects strategy skills based on task_type classification:

| Task Type | Strategy Skill | Purpose |
|-----------|---------------|---------|
| `research` | `strategy/research_methodology` | Scope exploration, progressive depth |
| `retrieval` | `strategy/retrieval_strategy` | Query expansion, RAG methodology |
| `combined` | `strategy/task_decomposition` | Multi-intent parsing, sub-agent orchestration |
| `automation` | `strategy/automation_workflow` | Scope assessment, iterative completion |

Strategy skills should be loaded BEFORE domain skills in `skill_load_order` — they provide the execution framework that domain skills fill with specifics.
