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
make check                  # lint, types, unit tests and the offline self-test (no API keys needed)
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
| `make generate`                                                 | Regenerates the JSON Schemas, `e2e/support/*.types.ts` and `docs/metrics-catalog.md`            |

Python (`ai-eval`) is the single implementation of config loading. Playwright calls `ai-eval resolve`
once per run, checks the JSON against `config/schema/resolved-run.schema.json` and uses the generated
TypeScript types, so the two languages can never disagree about what is enabled.

### Running the evaluation (Playwright)

| Command                                 | What it does                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `npm run test:list`                     | Lists the projects and tests the config enables, without running anything                     |
| `npm test`                              | Runs every enabled application × interface against the apps in the config                     |
| `npm run test:smoke`                    | Runs only the goldens tagged `@smoke`                                                         |
| `npx playwright test --project rag-api` | Runs one project. Projects are named `<app>-<interface>`                                      |
| `npx playwright test --grep @refunds`   | Runs one topic. Every test is tagged `@<app> @<interface>` plus its golden's own tags         |
| `npm run test:offline`                  | Keyless self-test: the API projects against the mock replay server (see below)                |
| `npm run test:unit`                     | Unit tests of the framework itself: parsers, adapters, matchers, project builder, mock server |
| `npm run test:report`                   | Opens the HTML report                                                                         |

Each golden becomes one test with three steps:

1. **Get the answer**, through the app's API client or, in UI projects, through its page object in Chromium.
2. **Functional checks**: an answer arrived, must and must-not phrases, expected sources, handoffs and guardrails, and the latency budget.
3. **DeepEval metrics**: only the ones enabled for that app.

Checks and metrics are soft assertions, so one run lists every failure, each with its score and the judge's reason:

```
mentions "upgrade" ✗ not in "Your seat has been updated to 21C for confirmation IR-D204."
tool_correctness 0.00 < 0.80 — [ Tool Calling Reason: Incomplete tool usage: missing tools ['cancel_flight'] …
```

- **Projects come from the config.** `setup-anythingllm` runs first when an enabled app uses AnythingLLM, and it is
  safe to re-run. If `ANYTHINGLLM_API_KEY` is empty, it creates an API key and keeps it in `playwright/.auth/`
  (gitignored). It configures the `acme-air` (RAG, query mode) and `acme-air-assistant` (chatbot, chat mode)
  workspaces and embeds `sample-apps/anythingllm/corpus/`. When UI tests run, it also finishes AnythingLLM's
  onboarding, without which the UI sends every page to `/onboarding`. For a password-protected AnythingLLM, set
  `ANYTHINGLLM_PASSWORD`: the setup uses it to create the API key and signs in once for the UI tests.
- **Evaluation projects never retry**, because a retry would hide a flaky answer. Use `execution.repeat` to measure
  flakiness instead.
- **The test pyramid:** API projects run every golden; UI projects run only the critical journeys, tagged `ui`.
- **Outputs:** `playwright-report/` (each test has `observation.json`, `deepeval.json` and `capture.json` attached),
  `reports/captures/<run-id>/` (PII-redacted answers for `make eval-batch`) and, in CI, `reports/junit/`.

**Offline self-test.** `config/eval.config.offline.yaml` points every app at `sample-apps/mock-server/`, which
replays the goldens' expected answers over the real ChatKit and AnythingLLM protocols. Playwright starts it and the
scoring service. It needs neither Docker nor API keys, and it scores with `tool_correctness`,
`conversation_tool_correctness` and `exact_match`, which need no judge LLM. It tests the framework end to end, not the
quality of any app.

### Scoring answers (eval engine)

| Command                           | What it does                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `make serve`                      | Starts the scoring service on `execution.service` (loopback only). Playwright starts it itself in `inline` mode |
| `make judge-check`                | Makes one tiny judge LLM call, so a bad key or model name fails before a long run                               |
| `make eval-batch RUN=<run-id>`    | Re-scores `reports/captures/<run-id>/` offline; writes `results.json`, `summary.md` and DeepEval's HTML report  |
| `make eval-deepeval RUN=<run-id>` | Scores the same captures as one pytest test each, through `deepeval test run` (and Confident AI, if you log in) |

Playwright sends `POST /v1/evaluate` with what the app produced: the answer, plus the retrieved chunks, tool calls
or conversation turns. It also sends the golden's id. The engine adds the golden's expectations and runs only the
enabled metrics. The contract is `config/schema/eval-api.schema.json`, with TypeScript types in
`e2e/support/eval-api.types.ts`.

- A metric is **skipped** when the golden lacks what it compares against, e.g. no `expected_output`. It is an
  **error** when the captured answer lacks a field the adapter must supply, e.g. `retrieval_context`.
- Pass or fail is DeepEval's own `metric.success`. With `execution.repeat: N`, a metric passes only when all N
  measurements pass, and the score is their mean.
- Every measurement gets a fresh metric object. Judge calls are capped by `execution.max_concurrent_metrics` and
  cached in `reports/.cache/judgments` when `execution.cache` is on.

## Standards

- Playwright best practices are enforced with `eslint-plugin-playwright`. Examples: web-first assertions only, no fixed waits, no `networkidle`.
- TypeScript runs in `strict` mode. Python uses `ruff` and `mypy --strict`.
- Dependencies are pinned. Lockfiles are committed. New releases wait 14 days before they are used.
- Secrets are referenced only by environment-variable name. Telemetry is off by default.
