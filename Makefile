# Thin convenience wrapper. The npm scripts and `uv run` commands are the real,
# cross-platform entry points; every target here just calls them.
SHELL := /bin/bash
.DEFAULT_GOAL := help

UV := uv run --directory eval-engine

.PHONY: help install lint format typecheck test-py validate generate check-generated check \
	serve judge-check eval-batch eval-deepeval clean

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

validate: ## Validate the eval config (EVAL_CONFIG=... selects a profile)
	npm run config:validate

generate: ## Regenerate JSON Schemas, TypeScript types and docs/metrics-catalog.md
	npm run config:schema
	npm run config:types
	npm run docs:metrics

check-generated: ## Fail if any generated file is out of date
	npm run check:generated

check: lint typecheck test-py check-generated validate ## Everything CI's quality jobs run

serve: ## Start the DeepEval scoring service (execution.service; Playwright normally starts it)
	npm run eval:serve

judge-check: ## One tiny judge LLM call: fails fast on a bad key or model name
	npm run eval:judge-check

RUN ?= $(error set RUN=<run-id>, a folder under reports/captures)
eval-batch: ## Re-score captured answers offline (RUN=<run-id>); reports in reports/deepeval
	npm run eval:batch -- --captures reports/captures/$(RUN)

eval-deepeval: ## Same captures through DeepEval's pytest runner (RUN=<run-id>)
	EVAL_CAPTURES=reports/captures/$(RUN) $(UV) deepeval test run evals/

clean: ## Remove reports and test outputs
	rm -rf reports playwright-report blob-report test-results redteam/generated
