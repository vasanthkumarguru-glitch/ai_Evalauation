# Thin convenience wrapper. The npm scripts and `uv run` commands are the real,
# cross-platform entry points; every target here just calls them.
SHELL := /bin/bash
.DEFAULT_GOAL := help

UV := uv run --directory eval-engine

.PHONY: help install lint format typecheck test-py check clean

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

check: lint typecheck test-py ## Everything CI's quality jobs run

clean: ## Remove reports and test outputs
	rm -rf reports playwright-report blob-report test-results redteam/generated
