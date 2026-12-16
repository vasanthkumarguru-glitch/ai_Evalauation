"""Local scoring service that Playwright posts answers to (`ai-eval serve`).

It listens on loopback only (127.0.0.1 / ::1 by config validation) and is started by Playwright's
`webServer`. The config is validated before the app is created, so a bad config stops the whole
Playwright run before the first test.
"""

from __future__ import annotations

from fastapi import FastAPI, HTTPException

from ai_eval import __version__
from ai_eval.contract import EvaluateRequest, EvaluateResponse, HealthResponse
from ai_eval.engine import ApplicationDisabledError, Engine, GoldenNotFoundError
from ai_eval.plan import RunPlan
from ai_eval.test_cases import CaseMismatchError


def create_app(engine: Engine) -> FastAPI:
    app = FastAPI(
        title="ai-eval scoring service",
        version=__version__,
        description="Scores captured answers with the enabled DeepEval metrics of each application.",
    )

    @app.get("/health")
    def health() -> HealthResponse:
        return engine.health()

    @app.get("/v1/plan")
    def plan() -> RunPlan:
        """Enabled applications and metrics, with effective thresholds."""
        return engine.plan

    @app.post("/v1/evaluate")
    async def evaluate(request: EvaluateRequest) -> EvaluateResponse:
        try:
            return await engine.evaluate(request)
        except ApplicationDisabledError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except GoldenNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from None
        except CaseMismatchError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

    return app


def serve(engine: Engine, *, host: str, port: int) -> None:  # pragma: no cover - thin uvicorn wrapper
    import uvicorn  # noqa: PLC0415

    uvicorn.run(create_app(engine), host=host, port=port, log_level="warning", access_log=False)
