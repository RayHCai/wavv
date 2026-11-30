# System Prompts

Versioned prompt templates for specialized LLM roles within the agent lifecycle. Each file is a complete system prompt injected into a specific phase (planning, evaluation, skill routing, etc.).

## Activation signals

This folder is NOT a task skill — it is infrastructure. The skill router should not activate it for task execution. Files are loaded by `agent_runtime.prompt_loader.load_prompt()`.

## Files

- **planner.md** — Plan generation strategy
- **evaluator.md** — Output validation against rubric
- **skill_router.md** — Confidence-based skill folder scoring
- **metrics_generator.md** — Dynamic evaluation rubric generation
- **metrics_augmenter.md** — Plan-aware rubric augmentation
- **reflection.md** — Post-run optimization note generation
