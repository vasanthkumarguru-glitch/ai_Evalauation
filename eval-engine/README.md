# ai-eval (eval-engine)

The Python half of the framework. It owns everything DeepEval-related:

- **Config validation**: Pydantic models for `config/eval.config.yaml`, including the two-level `enabled` flags. It also exports the JSON Schema that the TypeScript side validates against.
- **Metric catalog and factory**: one entry per metric key. The factory creates fresh DeepEval metric objects for each evaluation.
- **Scoring service**: FastAPI on `127.0.0.1`. Playwright starts it as a `webServer` and posts each captured answer to `POST /v1/evaluate`.
- **Batch evaluator**: re-scores saved captures with `deepeval.evaluate()`. There is also a pytest suite for `deepeval test run`.

```bash
uv sync                    # create .venv with runtime + dev dependencies
uv run ai-eval --help      # CLI
uv run pytest              # unit tests (no API keys needed)
uv run ruff check . && uv run ruff format --check . && uv run mypy
```

See the repository [README](../README.md) and [docs/](../docs) for the full picture.
