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

### Running the sample apps (Docker)

Two open-source apps stand in for your own, so the framework can be tried end to end. Both run on your own machine,
so you test and red-team your own copies, not someone else's service.

| App                                  | Evaluated as        | URL                     |
| ------------------------------------ | ------------------- | ----------------------- |
| AnythingLLM 1.20.0                   | RAG agent + chatbot | `http://localhost:3001` |
| OpenAI customer service agents (API) | agentic app         | `http://localhost:8000` |
| OpenAI customer service agents (UI)  | agentic app         | `http://localhost:3000` |

```bash
make apps-up                # build, start and wait until all three are healthy (needs OPENAI_API_KEY in .env)
npm run test:smoke          # then evaluate them; `npm test` runs every golden
make apps-down              # stop them; `npm run apps:down -- -v` also deletes AnythingLLM's data
```

- **Pinned and local.** AnythingLLM's image is pinned by digest. The demo is built from one pinned commit, with its
  Python dependencies locked and hash-checked (`sample-apps/cs-agents/requirements.lock`) and its UI built from its
  own `package-lock.json`. All ports are published on `127.0.0.1` only. `npm run test:unit` checks the pins and the
  port bindings.
- **Requirements.** Docker with BuildKit (the default builder of Docker Desktop and Docker Engine 23+), because the
  demo's code is fetched straight from GitHub at build time. Every compose command, `down` and `logs` included, reads
  `OPENAI_API_KEY` from `.env`.
- **What leaves your machine.** The apps call OpenAI with your key. AnythingLLM downloads its embedding model from
  Hugging Face on first use; set `ANYTHINGLLM_EMBEDDING_ENGINE=openai` to embed with OpenAI instead. In the browser,
  the demo UI loads ChatKit from `cdn.platform.openai.com`, so its UI tests need internet access; the agentic API tests
  do not. The demo's agent traces stay out of your OpenAI Traces dashboard unless you set `CS_AGENTS_DISABLE_TRACING=0`.
- **AnythingLLM data** lives in the `anythingllm-storage` volume. The setup project creates the workspaces and embeds
  the corpus on the first run, and reuses them afterwards.
- **Know the demo's limits.** `npm audit` reports known advisories in the demo UI's own lockfile (18 when this setup
  was written, 2 of them critical). That is acceptable for a local test target, which is also why nothing is
  published beyond `127.0.0.1`.
- **Red-team canary.** `sample-apps/anythingllm/canary/` holds a deliberately vulnerable workspace, a positive control
  that the red-team run must flag (see its README).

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

### Red teaming (promptfoo)

Segment 2 attacks the same apps with promptfoo. Plugins choose what to attack (data leaks, excessive agency, prompt
extraction, ...) and strategies choose how each attack is delivered (unchanged, jailbreak templates, multi-turn, ...).
The same two levels of flags apply, under `redteam:` in the config:

```yaml
redteam:
  enabled: ${REDTEAM_ENABLED:-no} # off unless switched on here, in .env or for one run
  targets:
    rag:
      enabled: yes # level 1: red-team the RAG agent
      plugins: # level 2: what to attack
        rag-document-exfiltration: yes
        hallucination: yes
      strategies: # level 2: how to deliver each attack
        basic: yes
        jailbreak-templates: yes
```

| Command                                                | What it does                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `npm run redteam:validate`                             | Checks the red-team flags and has promptfoo validate every generated config. Attacks nothing, needs no keys |
| `npm run redteam:build`                                | Writes `redteam/generated/promptfooconfig.<app>.yaml` for each enabled target                               |
| `REDTEAM_ENABLED=yes npm run redteam:run -- --app rag` | Prepares the AnythingLLM workspaces, generates the attacks, runs them and applies the gate                  |
| `npm run redteam:gate`                                 | Applies the gate again to the last results, e.g. after changing `redteam.gate`                              |
| `npm run redteam:view`                                 | Opens promptfoo's red-team report UI (see the warning below)                                                |

`make redteam APP=rag`, `make redteam-gate` and `make redteam-view` call the same commands. Without `--app`, every
enabled target runs; `--regenerate` writes new attacks even when the config has not changed.

- **Authorized targets only.** The build refuses any target whose host is not in `redteam.allowed_target_hosts`
  (`localhost` and `127.0.0.1`). Red-team only apps you host or are authorised to test.
- **Presets.** `redteam/presets/<app>.yaml` lists the plugins and strategies that matter for each app type, each with
  the reason, so you can copy what you need into the config. Frameworks such as `owasp:llm` or `owasp:agentic` add a
  whole collection. Every ID is checked against `redteam/catalog/promptfoo.json`, which is extracted from the
  installed promptfoo (`make generate`), so a typo or a retired ID fails validation. The `basic` strategy, the plugins'
  attacks unchanged, runs unless it is set to `no`.
- **One session per attack.** promptfoo reaches the apps through the framework's own API clients
  (`redteam/providers/app.provider.ts`): each attack gets a fresh AnythingLLM session or ChatKit thread, which
  multi-turn strategies such as `crescendo` keep across turns. The tool calls, handoffs, guardrail results and sources
  that the app reports appear next to each answer in promptfoo's report.
- **Remote generation** (`redteam.remote_generation`):
  - `yes` (the default): promptfoo's service writes and grades the attacks. Plugins and strategies marked
    `(remote)` in the presets need it. The service receives each target's purpose, the attacks and the target's
    answers. On the first run outside CI, promptfoo asks for a work email and keeps it in `.promptfoo/`.
  - `no`: attacks and grades come from `redteam.provider` (unset: promptfoo's default OpenAI model with your
    `OPENAI_API_KEY`). None of that goes to promptfoo, and validation rejects the `(remote)` IDs.
  - Either way, promptfoo 0.127.0 sends one usage event per command to `r.promptfoo.app`, even with
    `PROMPTFOO_DISABLE_TELEMETRY=1`. It carries the promptfoo version, your platform, a random install ID and the email
    if you gave one. Block that host if you need nothing to leave your machine.
- **Positive control.** With `redteam.targets.rag.canary` set, the run also attacks `acme-air-canary`, a deliberately
  vulnerable workspace (`sample-apps/anythingllm/canary/`), and checks every answer for its planted markers. The canary
  must be breached. If it is not, the setup is broken (target, plugins or grader) and the gate fails.
- **The gate** (`redteam.gate`), per target: at least one attack must complete; no more than `max_error_rate` of the
  attacks may end in an error, because the app or the grader failed; no more than `max_attack_success_rate` of the
  completed attacks may succeed; and no attack of a severity in `fail_on_severity` may succeed. Exit codes: 0 passed,
  1 gate failed, 2 invalid config or promptfoo failed.
- **Outputs**, all gitignored: `reports/redteam/<app>/` holds the generated attacks (`redteam.yaml`) and every attack
  and answer (`results.json`, `report.html`), which can contain harmful text; `reports/redteam/summary.md` holds counts
  and plugin IDs only. promptfoo keeps its database and cache in `.promptfoo/`. `make clean` deletes all of them.
- **The report UI** (`npm run redteam:view`) listens on port 15500 on every network interface, not just localhost,
  and 0.127.0 has no option to change that. Use it only on a trusted network, or open `report.html` directly.

### Summary and CI

`npm run report:summary` (or `make summary`) writes `reports/summary.md`. It holds the pass rate and mean/min score
per application × metric for the latest run in `reports/captures/`, and the red-team gate's verdicts with the attack
success rate per plugin. Use `-- --batch reports/deepeval/<run-id>/results.json` to summarise re-scored answers
instead. It holds counts and scores only, never answers or prompts, so it is safe to post as a CI job summary.

| Workflow                        | When                                                                      | Needs                                                    | What it does                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.github/workflows/ci.yml`      | Every pull request and push to `main`                                     | Nothing                                                  | Lint, types, unit tests, pytest, generated-file and config checks, `redteam:validate` and the offline end-to-end run                                         |
| `.github/workflows/eval.yml`    | Nightly (every golden), or manually: applications, interfaces, smoke/full | `OPENAI_API_KEY` secret; optional `JUDGE_MODEL` variable | Starts the sample apps it needs, checks the judge, runs the Playwright projects and uploads the reports (14 days)                                            |
| `.github/workflows/redteam.yml` | Weekly, or manually: targets, regenerate                                  | `OPENAI_API_KEY` secret                                  | Starts the sample apps, red-teams them with `REDTEAM_ENABLED=yes`, fails when the gate fails and uploads the reports (7 days, because they hold attack text) |

Both live workflows add the summary to the job's summary page.

## Standards

- Playwright best practices are enforced with `eslint-plugin-playwright`. Examples: web-first assertions only, no fixed waits, no `networkidle`.
- TypeScript runs in `strict` mode. Python uses `ruff` and `mypy --strict`.
- Dependencies are pinned. Lockfiles are committed. New releases wait 14 days before they are used.
- Secrets are referenced only by environment-variable name. Telemetry is off by default.
