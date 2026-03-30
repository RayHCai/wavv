"""Post-run reflection system.

Reviews a completed task run and writes optimization notes for future
agents.  Notes are stored in a persistent JSONL file and loaded into
future runs as additional planning context.
"""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import anthropic

from agent_runtime.observability import AgentTracer
from agent_runtime.prompt_loader import load_prompt
from shared.types import (
    AgentPlan,
    CallBudget,
    EvaluationMetrics,
    SelfEvaluation,
)

logger = logging.getLogger(__name__)
_client = anthropic.Anthropic()

_DEFAULT_REFLECTION_MODEL = 'claude-haiku-4-5-20251001'
_MIN_SCORE_FOR_SKIP = 8
_NOTES_FILENAME = 'reflection_notes.jsonl'
_MAX_NOTES_TO_LOAD = 5
_NOTES_BASE_DIR = os.environ.get(
    'REFLECTION_NOTES_DIR',
    str(Path.home() / '.wavv' / 'agent_notes'),
)

# ---------------------------------------------------------------------------
# Structured tool for reflection
# ---------------------------------------------------------------------------

_REFLECT_TOOL: dict = {
    'name': 'submit_reflection',
    'description': (
        'Submit structured optimization notes from a completed task run. '
        'Focus on actionable learnings that would help future agents.'
    ),
    'input_schema': {
        'type': 'object',
        'required': ['summary', 'lessons'],
        'properties': {
            'summary': {
                'type': 'string',
                'description': 'One-sentence summary of the run outcome.',
            },
            'lessons': {
                'type': 'array',
                'items': {
                    'type': 'object',
                    'required': ['category', 'note'],
                    'properties': {
                        'category': {
                            'type': 'string',
                            'enum': [
                                'tool_usage',
                                'search_strategy',
                                'data_extraction',
                                'output_quality',
                                'efficiency',
                                'skill_gap',
                            ],
                        },
                        'note': {
                            'type': 'string',
                            'description': 'Actionable optimization note.',
                        },
                    },
                },
                'description': 'List of 1-5 actionable lessons from this run.',
            },
            'recommended_skills': {
                'type': 'array',
                'items': {'type': 'string'},
                'description': 'Skill folders that were most useful for this task type.',
            },
        },
    },
}


# ---------------------------------------------------------------------------
# ReflectionNote
# ---------------------------------------------------------------------------


class ReflectionNote:
    """A single reflection note from a completed run."""

    def __init__(
        self,
        task_id: str,
        agent_task_id: str,
        summary: str,
        lessons: list[dict],
        recommended_skills: list[str],
        evaluation_score: int,
        evaluation_passed: bool,
        skill_gaps: list[dict],
        timestamp: str | None = None,
        task_category: str | None = None,
        **_extra: Any,  # tolerate unknown fields from old JSONL entries
    ) -> None:
        self.task_id = task_id
        self.agent_task_id = agent_task_id
        self.summary = summary
        self.lessons = lessons
        self.recommended_skills = recommended_skills
        self.evaluation_score = evaluation_score
        self.evaluation_passed = evaluation_passed
        self.skill_gaps = skill_gaps
        self.timestamp = timestamp or datetime.now(timezone.utc).isoformat()
        self.task_category = task_category

    def to_dict(self) -> dict:
        return {
            'task_id': self.task_id,
            'agent_task_id': self.agent_task_id,
            'summary': self.summary,
            'lessons': self.lessons,
            'recommended_skills': self.recommended_skills,
            'evaluation_score': self.evaluation_score,
            'evaluation_passed': self.evaluation_passed,
            'skill_gaps': self.skill_gaps,
            'timestamp': self.timestamp,
            'task_category': self.task_category,
        }

    def to_prompt_block(self) -> str:
        lines = [
            f'- [{self.timestamp[:10]}] score={self.evaluation_score}: {self.summary}'
        ]
        for lesson in self.lessons:
            lines.append(
                f'  - [{lesson.get("category", "general")}] {lesson.get("note", "")}'
            )
        return '\n'.join(lines)


# ---------------------------------------------------------------------------
# Persistence helpers
# ---------------------------------------------------------------------------


def _notes_path() -> Path:
    """Return the path to the reflection notes JSONL file."""
    base = Path(_NOTES_BASE_DIR)
    base.mkdir(parents=True, exist_ok=True)
    return base / _NOTES_FILENAME


def load_recent_notes(
    limit: int = _MAX_NOTES_TO_LOAD,
    category: str | None = None,
) -> list[ReflectionNote]:
    """Load the most recent reflection notes from the JSONL file.

    When *category* is provided, only notes with a matching
    ``task_category`` are returned.  Notes without a ``task_category``
    (from older runs) are skipped when filtering.
    """
    path = _notes_path()
    if not path.exists():
        return []

    notes: list[ReflectionNote] = []
    try:
        with path.open(encoding='utf-8') as f:
            for raw_line in f:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    data = json.loads(line)
                    note = ReflectionNote(**data)
                    if category is not None and note.task_category != category:
                        continue
                    notes.append(note)
                except (json.JSONDecodeError, TypeError):
                    continue
    except OSError:
        logger.warning('Failed to read reflection notes', exc_info=True)
        return []

    return notes[-limit:]


def format_notes_for_planner(notes: list[ReflectionNote]) -> str:
    """Format reflection notes as a prompt block for the planner."""
    if not notes:
        return ''
    parts = ['## Optimization Notes from Prior Runs\n']
    parts.append(
        'The following lessons were learned from previous task executions. '
        'Use these to inform your strategy:\n'
    )
    for note in notes:
        parts.append(note.to_prompt_block())
    return '\n'.join(parts)


# ---------------------------------------------------------------------------
# Reflection entry point
# ---------------------------------------------------------------------------


def reflect(
    task_id: str,
    agent_task_id: str,
    plan: AgentPlan | None,
    evaluation: SelfEvaluation | None,
    evaluation_metrics: EvaluationMetrics | None,
    tracer: AgentTracer,
    call_budget: CallBudget | None = None,
    model: str | None = None,
    task_category: str | None = None,
) -> ReflectionNote | None:
    """Run post-task reflection and persist the notes.

    Makes a single cheap LLM call (Haiku) to produce structured notes.
    Only fires when there is something actionable to learn — skips runs
    that passed with a high score (>= 8) to avoid wasting LLM calls on
    one-line summaries with no useful lessons.

    Never raises — failures are logged and ``None`` is returned.
    """
    _reflection_model = model or _DEFAULT_REFLECTION_MODEL

    if evaluation is None:
        return None

    # Skip reflection for clean, high-scoring runs — there's nothing to learn
    if (
        evaluation.passed
        and evaluation.score >= _MIN_SCORE_FOR_SKIP
        and not evaluation.skill_gaps
    ):
        logger.debug(
            'Skipping reflection for task %s — passed with score %d and no skill gaps',
            task_id,
            evaluation.score,
        )
        return None

    try:
        plan_text = plan.plan_text[:500] if plan else '(no plan)'
        metrics_text = (
            evaluation_metrics.to_prompt()[:500] if evaluation_metrics else ''
        )

        user_content = (
            f'Task ID: {task_id}\n'
            f'Plan summary: {plan_text}\n'
            f'Evaluation: passed={evaluation.passed}, score={evaluation.score}\n'
            f'Feedback: {evaluation.feedback}\n'
            f'Issues: {evaluation.issues}\n'
            f'Skill gaps: {evaluation.skill_gaps}\n'
            f'Metrics: {metrics_text}\n\n'
            'Produce 1-5 actionable lessons from this run.'
        )

        _reflect_system = load_prompt('reflection')
        response = _client.messages.create(
            model=_reflection_model,
            max_tokens=512,
            system=[
                {
                    'type': 'text',
                    'text': _reflect_system,
                    'cache_control': {'type': 'ephemeral'},
                }
            ],
            tools=[_REFLECT_TOOL],
            tool_choice={'type': 'any'},
            messages=[{'role': 'user', 'content': user_content}],
        )

        if call_budget is not None:
            call_budget.consume()

        tracer.llm_call(
            model=_reflection_model,
            prompt=[{'role': 'user', 'content': user_content}],
            response=[b.model_dump() for b in response.content],
            name='post-run-reflection',
            usage=response.usage,
        )

        for block in response.content:
            if block.type == 'tool_use' and block.name == 'submit_reflection':
                data = block.input
                note = ReflectionNote(
                    task_id=task_id,
                    agent_task_id=agent_task_id,
                    summary=data.get('summary', ''),
                    lessons=list(data.get('lessons', [])),
                    recommended_skills=list(data.get('recommended_skills', [])),
                    evaluation_score=evaluation.score,
                    evaluation_passed=evaluation.passed,
                    skill_gaps=evaluation.skill_gaps,
                    task_category=task_category,
                )

                # Persist to JSONL
                path = _notes_path()
                with path.open('a', encoding='utf-8') as f:
                    f.write(json.dumps(note.to_dict(), default=str) + '\n')

                logger.info(
                    'Reflection note saved for task %s: %s',
                    task_id,
                    note.summary[:80],
                )
                return note

    except Exception:
        logger.warning(
            'Post-run reflection failed for task %s — skipping',
            task_id,
            exc_info=True,
        )

    return None
