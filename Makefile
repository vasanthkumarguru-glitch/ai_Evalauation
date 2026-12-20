# Thin convenience wrapper. The npm scripts and `uv run` commands are the real,
# cross-platform entry points; every target here just calls them.
SHELL := /bin/bash
.DEFAULT_GOAL := help

UV := uv run --directory eval-engine

.PHONY: help install lint format typecheck test-py test-unit test-offline check-generated validate generate check \
	test-list test test-smoke report mock serve judge-check eval-batch eval-deepeval clean \
	apps-up apps-down apps-logs apps-ps redteam-build redteam-validate redteam redteam-gate redteam-view summary

help: ## List available targets
	@grep -hE '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

install: ## Install Node + Python dependencies and the Chromium browser
	npm ci
	uv sync --directory eval-engine --locked
	npx playwright install chromium

lint: ## Lint and format-check TypeScript and Python
	npm run lint
	npm run format:check
	$(UV) ruff check .
	$(UV) ruff format --check .

format: ## Auto-format TypeScript and Python
	npm run format
	$(UV) ruff format .
	$(UV) ruff check --fix .

typecheck: ## Type-check TypeScript (tsc) and Python (mypy --strict)
	npm run typecheck
	$(UV) mypy

test-py: ## Python unit tests (pytest, no API keys needed)
	$(UV) pytest

test-unit: ## TypeScript unit tests of the Playwright framework (no browser, no API keys)
	npm run test:unit

test-offline: ## Keyless end-to-end self-test: the API projects against the mock replay server
	npm run test:offline

validate: ## Validate the eval config (EVAL_CONFIG=... selects a profile)
	npm run config:validate

generate: ## Regenerate JSON Schemas, TypeScript types, docs/metrics-catalog.md and the promptfoo catalog
	npm run config:schema
	npm run config:types
	npm run docs:metrics
	npm run redteam:catalog

check-generated: ## Fail if any generated file is out of date
	npm run check:generated

check: lint typecheck test-py test-unit check-generated validate redteam-validate test-offline ## Everything CI's quality jobs run

test-list: ## List the projects and tests the config enables, without running them
	npm run test:list

test: ## Run the evaluation: every enabled application × interface (needs the sample apps)
	npm test

test-smoke: ## Run only the goldens tagged @smoke
	npm run test:smoke

report: ## Open the last Playwright HTML report
	npm run test:report

mock: ## Start the offline mock replay server on 127.0.0.1:4010 (the offline run starts it itself)
	npm run mock:start

apps-up: ## Build and start the sample apps (Docker), waiting until they are healthy; needs .env with OPENAI_API_KEY
	npm run apps:up

apps-down: ## Stop the sample apps (AnythingLLM's data volume is kept; see README to delete it)
	npm run apps:down

apps-logs: ## Show the last log lines of the sample apps
	npm run apps:logs

apps-ps: ## Show the sample apps' containers and health
	npm run apps:ps

serve: ## Start the DeepEval scoring service (execution.service; Playwright normally starts it)
	npm run eval:serve

judge-check: ## One tiny judge LLM call: fails fast on a bad key or model name
	npm run eval:judge-check

RUN ?= $(error set RUN=<run-id>, a folder under reports/captures)
eval-batch: ## Re-score captured answers offline (RUN=<run-id>); reports in reports/deepeval
	npm run eval:batch -- --captures reports/captures/$(RUN)

eval-deepeval: ## Same captures through DeepEval's pytest runner (RUN=<run-id>)
	EVAL_CAPTURES=reports/captures/$(RUN) $(UV) deepeval test run evals/

redteam-build: ## Write the promptfoo red-team configs of the enabled targets to redteam/generated/
	npm run redteam:build

redteam-validate: ## Check the red-team flags and generated configs with promptfoo validate (attacks nothing)
	npm run redteam:validate

redteam: ## Red-team the enabled targets (APP=rag,agentic for some); needs the sample apps and red teaming on
	npm run redteam:run -- $(if $(APP),--app $(APP))

redteam-gate: ## Re-apply the red-team gate to the last results (APP=... for some targets)
	npm run redteam:gate -- $(if $(APP),--app $(APP))

redteam-view: ## Open promptfoo's red-team report UI on port 15500 (it listens on all network interfaces)
	npm run redteam:view

summary: ## Write reports/summary.md: scores of the latest evaluation run and the red-team verdicts
	npm run report:summary

clean: ## Remove reports, test outputs, promptfoo's local database and the saved UI sign-in
	rm -rf reports playwright-report blob-report test-results redteam/generated .promptfoo playwright/.auth
