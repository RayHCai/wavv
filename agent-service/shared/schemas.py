# Output schemas are now generated dynamically by the metrics generator LLM
# based on the task description and context. No hardcoded schemas are needed.
#
# The metrics generator produces an `expected_output_schema` field in
# EvaluationMetrics, which is then used as the skill's output_schema for
# structural validation and schema enforcement.
#
# This file is kept as a namespace for any future static schema utilities.
