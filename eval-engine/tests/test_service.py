"""The scoring service end to end over HTTP. Deterministic metrics (tool correctness, exact match) run
for real in DeepEval; LLM-judged metrics are replaced with monkeypatched `a_measure`."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from deepeval.metrics import TaskCompletionMetric, ToxicityMetric
from fastapi.testclient import TestClient

from ai_eval.config.loader import LoadedConfig, load_config
from ai_eval.engine import Engine
from ai_eval.service import create_app
from tests.conftest import OFFLINE_CONFIG, REPO_ROOT
from tests.fakes import agentic_config, fake_judge_factory, single_turn, update_seat

DETERMINISTIC = {
    "tool_correctness": {"enabled": True},
    "conversation_tool_correctness": {"enabled": True},
    "exact_match": {"enabled": True},
}


def _client(loaded: LoadedConfig, tmp_path: Path | None = None) -> TestClient:
    engine = Engine(loaded, judge_factory=fake_judge_factory, cache_dir=tmp_path)
    return TestClient(create_app(engine))


def _results(response: Any) -> dict[str, dict[str, Any]]:
    assert response.status_code == 200, response.text
    return {result["metric"]: result for result in response.json()["results"]}


def _fake_measure(score: float, reason: str = "fake judgment") -> Callable[..., Any]:
    async def a_measure(self: Any, test_case: Any, *args: Any, **kwargs: Any) -> float:
        self.score = score
        self.success = score >= self.threshold
        self.reason = reason
        return score

    return a_measure


# ── Health, plan and errors ──────────────────────────────────────────────────────────────────────


def test_health_and_plan_follow_the_flags() -> None:
    client = _client(load_config(OFFLINE_CONFIG, root=REPO_ROOT, env={}))
    health = client.get("/health").json()
    assert health["status"] == "ok"
    assert health["applications"] == ["agentic", "rag", "chatbot"]
    assert health["judge"] is None
    plan = client.get("/v1/plan").json()
    assert [metric["key"] for metric in plan["agentic"]["metrics"]] == [
        "tool_correctness",
        "conversation_tool_correctness",
    ]


def test_disabled_application_is_refused(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    response = client.post(
        "/v1/evaluate",
        json={**single_turn("seat-change"), "application": "rag"},
    )
    assert response.status_code == 409
    assert "application 'rag' is disabled" in response.json()["detail"]


def test_unknown_golden_and_wrong_case_kind(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    assert client.post("/v1/evaluate", json=single_turn("nope")).status_code == 404
    conversation = {
        "application": "agentic",
        "golden_id": "seat-change",
        "case": {"kind": "conversation", "turns": [{"role": "user", "content": "Hi"}]},
    }
    response = client.post("/v1/evaluate", json=conversation)
    assert response.status_code == 422
    assert "single-turn" in response.json()["detail"]


def test_malformed_payload_is_rejected(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    payload = single_turn("seat-change")
    payload["case"]["unexpected"] = True
    assert client.post("/v1/evaluate", json=payload).status_code == 422


# ── Deterministic metrics, scored for real ───────────────────────────────────────────────────────


def test_tool_correctness_passes_and_fails_with_a_reason(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    good = _results(
        client.post(
            "/v1/evaluate",
            json=single_turn("seat-change", "Your seat is now 14C.", tools_called=[update_seat()]),
        )
    )
    assert good["tool_correctness"]["status"] == "passed"
    assert good["tool_correctness"]["score"] == 1.0
    assert good["tool_correctness"]["judge"] is None
    assert good["exact_match"]["status"] == "passed"

    bad = _results(
        client.post(
            "/v1/evaluate", json=single_turn("seat-change", "Done.", tools_called=[{"name": "cancel_flight"}])
        )
    )
    assert bad["tool_correctness"]["status"] == "failed"
    assert "missing tools ['update_seat']" in bad["tool_correctness"]["reason"]


def test_expecting_no_tools_is_scored(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    results = _results(client.post("/v1/evaluate", json=single_turn("no-tools-expected", tools_called=[])))
    assert results["tool_correctness"]["status"] == "passed"


def test_skips_and_adapter_errors_are_reported(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    response = client.post("/v1/evaluate", json=single_turn("open-question"))
    results = _results(response)
    assert results["exact_match"]["status"] == "skipped"
    assert results["tool_correctness"]["status"] == "skipped"  # golden has no expected_tools
    assert response.json()["passed"] is True

    no_tools = _results(client.post("/v1/evaluate", json=single_turn("seat-change", "Your seat is now 14C.")))
    assert no_tools["tool_correctness"]["status"] == "error"
    assert "adapter did not capture" in no_tools["tool_correctness"]["error"]


def test_conversations_get_only_multi_turn_metrics(tmp_path: Path) -> None:
    client = _client(agentic_config(tmp_path, DETERMINISTIC))
    conversation = {
        "application": "agentic",
        "golden_id": "two-turns",
        "case": {
            "kind": "conversation",
            "turns": [
                {"role": "user", "content": "I want to change my seat."},
                {"role": "assistant", "content": "Which booking?", "tools_called": []},
                {"role": "user", "content": "Booking LL0EZ6, seat 14C please."},
                {"role": "assistant", "content": "Done.", "tools_called": [update_seat()]},
            ],
        },
    }
    results = _results(client.post("/v1/evaluate", json=conversation))
    assert set(results) == {"conversation_tool_correctness"}
    assert results["conversation_tool_correctness"]["status"] == "passed"


def test_a_disabled_metric_is_never_built(tmp_path: Path) -> None:
    metrics = {**DETERMINISTIC, "exact_match": {"enabled": False}}
    client = _client(agentic_config(tmp_path, metrics))
    results = _results(
        client.post("/v1/evaluate", json=single_turn("seat-change", tools_called=[update_seat()]))
    )
    assert set(results) == {"tool_correctness"}


# ── LLM-judged metrics (faked) ───────────────────────────────────────────────────────────────────


def test_one_metric_error_does_not_stop_the_others(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(TaskCompletionMetric, "a_measure", _fake_measure(0.9))

    async def broken(self: Any, *args: Any, **kwargs: Any) -> float:
        raise TimeoutError("judge timed out")

    monkeypatch.setattr(ToxicityMetric, "a_measure", broken)
    loaded = agentic_config(
        tmp_path, {"task_completion": {"enabled": True}, "toxicity": {"enabled": True}, **DETERMINISTIC}
    )
    response = _client(loaded).post(
        "/v1/evaluate", json=single_turn("seat-change", tools_called=[update_seat()])
    )
    results = _results(response)
    assert results["task_completion"]["status"] == "passed"
    assert results["task_completion"]["judge"] == "fake-judge"
    assert results["toxicity"]["status"] == "error"
    assert "TimeoutError: judge timed out" in results["toxicity"]["error"]
    assert results["tool_correctness"]["status"] == "passed"
    assert response.json()["passed"] is False


def test_repeat_requires_every_measurement_to_pass(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    scores = iter([0.9, 0.4])

    async def flaky(self: Any, *args: Any, **kwargs: Any) -> float:
        score = next(scores)
        self.score = score
        self.success = score >= self.threshold
        self.reason = f"scored {score}"
        return score

    monkeypatch.setattr(TaskCompletionMetric, "a_measure", flaky)
    loaded = agentic_config(tmp_path, {"task_completion": {"enabled": True}}, execution={"repeat": 2})
    result = _results(_client(loaded).post("/v1/evaluate", json=single_turn("seat-change")))[
        "task_completion"
    ]
    assert result["scores"] == [0.9, 0.4]
    assert result["score"] == pytest.approx(0.65)
    assert result["status"] == "failed"
    assert result["reason"] == "scored 0.4"


def test_identical_judgments_come_from_the_cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    async def counted(self: Any, test_case: Any, *args: Any, **kwargs: Any) -> float:
        calls.append(test_case.actual_output)
        self.score, self.success, self.reason = 0.8, True, "ok"
        return 0.8

    monkeypatch.setattr(TaskCompletionMetric, "a_measure", counted)
    loaded = agentic_config(tmp_path, {"task_completion": {"enabled": True}}, execution={"cache": True})
    client = _client(loaded, tmp_path / "cache")
    first = _results(client.post("/v1/evaluate", json=single_turn("seat-change", "A")))["task_completion"]
    second = _results(client.post("/v1/evaluate", json=single_turn("seat-change", "A")))["task_completion"]
    third = _results(client.post("/v1/evaluate", json=single_turn("seat-change", "B")))["task_completion"]
    assert (first["cached"], second["cached"], third["cached"]) == (False, True, False)
    assert second["score"] == 0.8
    assert calls == ["A", "B"]
