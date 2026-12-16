"""DeepEval-based evaluation engine for agentic apps, RAG agents and chatbots."""

import os

__version__ = "0.1.0"

# Opt out of DeepEval's usage telemetry unless the user decided otherwise. This runs before any
# `deepeval` import (every entry point imports this package first) because DeepEval reads its settings once.
os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")
