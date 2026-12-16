# AI Evaluation Framework

This framework evaluates three kinds of AI applications, all controlled from one config file:

- **agentic apps**
- **RAG agents**
- **chatbots**

| Segment                   | What it does                                                                                                                                                   | Tools                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **1. Quality evaluation** | Playwright drives each app through its **UI and its API** and checks the answer works. DeepEval then scores it with the metrics that matter for that app type. | Playwright (TypeScript), DeepEval (Python) |
| **2. Red teaming**        | Adversarial testing (prompt injection, jailbreaks, data leaks, excessive agency, ...) against the same apps.                                                   | Promptfoo                                  |

## Two levels of flags

In `config/eval.config.yaml`:

- **Level 1** turns an app type on or off.
- **Level 2** turns individual metrics on or off within that app type.

Anything switched off is never built and never run.

```yaml
applications:
  agentic:
    enabled: yes # level 1: evaluate agentic apps
    metrics:
      task_completion: { enabled: yes, threshold: 0.7 } # level 2: run this metric
      tool_correctness: { enabled: yes, threshold: 0.8 }
      step_efficiency: { enabled: no }
  rag:
    enabled: no # no RAG projects, no RAG metrics
```

## How it fits together

```
config/eval.config.yaml ──► playwright.config.ts ──► one project per enabled app × interface (api / ui)
                                    │
                    spec: get answer (API client or page object) → functional checks
                                    │
                                    ▼
                 eval-engine (FastAPI + DeepEval, 127.0.0.1) scores only the enabled metrics
                                    │
                    expect.soft(...).toPassMetric() · HTML report · PII-redacted captures
config/eval.config.yaml ──► redteam/build-config.ts ──► promptfoo redteam ──► gate ──► summary
```

## Repository layout

| Path           | Contents                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| `config/`      | Evaluation config files and their generated JSON Schema                                                      |
| `datasets/`    | Goldens (expected answers, tools and sources) per app type                                                   |
| `eval-engine/` | Python package `ai-eval`: config validation, metric catalog, scoring service, batch evaluator, pytest suites |
| `e2e/`         | Playwright TypeScript framework: fixtures, API clients, page objects, specs                                  |
| `redteam/`     | Promptfoo presets, config builder, custom provider, pass/fail gate                                           |
| `sample-apps/` | Docker Compose for the sample apps under test, plus an offline mock server                                   |
| `docs/`        | Architecture, configuration, metric catalog, standards                                                       |

## Quick start

Requirements: Node ≥ 22.22, [uv](https://docs.astral.sh/uv/), and Docker for the sample apps.

```bash
cp .env.example .env        # add OPENAI_API_KEY
make install                # npm ci + uv sync + Chromium
make check                  # lint, types and unit tests (no API keys needed)
```

Run `make help` to see every target.

### Working with the config

| Command                                                         | What it does                                                                                    |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run config:validate`                                       | Validates the config and the datasets of enabled apps; lists every problem with its line number |
| `npm run config:validate -- --check-env`                        | Also requires the API-key variables to be set                                                   |
| `EVAL_CONFIG=config/eval.config.offline.yaml npm run …`         | Switches profile (the offline profile needs no API keys)                                        |
| `npm run config:resolve`                                        | Prints the validated config with defaults, the run plan and the parsed goldens as JSON          |
| `uv run --directory eval-engine ai-eval list-metrics --app rag` | Lists the level-2 metric options for one application type (see `docs/metrics-catalog.md`)       |
| `make generate`                                                 | Regenerates the JSON Schemas, `e2e/support/config.types.ts` and `docs/metrics-catalog.md`       |

Python (`ai-eval`) is the single implementation of config loading. Playwright calls `ai-eval resolve`
once per run, checks the JSON against `config/schema/resolved-run.schema.json` and uses the generated
TypeScript types, so the two languages can never disagree about what is enabled.

## Standards

- Playwright best practices are enforced with `eslint-plugin-playwright`. Examples: web-first assertions only, no fixed waits, no `networkidle`.
- TypeScript runs in `strict` mode. Python uses `ruff` and `mypy --strict`.
- Dependencies are pinned. Lockfiles are committed. New releases wait 14 days before they are used.
- Secrets are referenced only by environment-variable name. Telemetry is off by default.
