from __future__ import annotations

from typing import Any

import pytest

from ai_eval.config.interpolate import InterpolationIssue, interpolate_string, interpolate_tree


@pytest.mark.parametrize(
    ("value", "env", "expected"),
    [
        ("${HOST}", {"HOST": "example.test"}, "example.test"),
        ("${HOST:-localhost}", {}, "localhost"),
        ("${HOST:-localhost}", {"HOST": ""}, "localhost"),
        ("${HOST:-localhost}", {"HOST": "box"}, "box"),
        ("${HOST-localhost}", {}, "localhost"),
        ("${HOST-localhost}", {"HOST": ""}, None),
        ("http://${HOST:-localhost}:${PORT:-3001}/api", {}, "http://localhost:3001/api"),
        ("${PORT:-8787}", {}, 8787),
        ("${RATIO:-0.25}", {}, 0.25),
        ("${FLAG:-no}", {}, False),
        ("${FLAG:-yes}", {}, True),
        ("${FLAG:-off}", {"FLAG": "on"}, True),
        ("${EMPTY:-}", {}, None),
        ("${NOTHING:-null}", {}, None),
        ("${LIST:-[1, 2]}", {}, "[1, 2]"),
        ("${MAP:-a: b}", {}, "a: b"),
        ("$${HOST}", {"HOST": "box"}, "${HOST}"),
        ("cost: $$5", {}, "cost: $5"),
        ("no expressions", {}, "no expressions"),
        ("port ${PORT:-8787}", {}, "port 8787"),
    ],
)
def test_interpolate_string(value: str, env: dict[str, str], expected: Any) -> None:
    assert interpolate_string(value, env) == expected


def test_unset_variable_without_default_is_an_issue() -> None:
    issues: list[InterpolationIssue] = []
    assert interpolate_string("${MISSING}", {}, path="a.b", issues=issues) is None
    assert issues == [
        InterpolationIssue(
            "a.b", "environment variable MISSING is not set (use ${MISSING:-default} to allow that)"
        )
    ]


def test_without_an_issue_list_problems_raise() -> None:
    with pytest.raises(ValueError, match="MISSING is not set"):
        interpolate_string("${MISSING}", {})


@pytest.mark.parametrize(
    "name", ["OPENAI_API_KEY", "ANTHROPIC_APIKEY", "GH_TOKEN", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY", "KEY"]
)
def test_secret_like_names_are_rejected(name: str) -> None:
    issues: list[InterpolationIssue] = []
    interpolate_string(f"${{{name}:-x}}", {name: "value"}, issues=issues)
    assert len(issues) == 1
    assert "looks like a secret" in issues[0].message


@pytest.mark.parametrize("name", ["KEYBOARD_LAYOUT", "MONKEY_URL", "TOKENIZER", "JUDGE_MODEL"])
def test_ordinary_names_are_not_mistaken_for_secrets(name: str) -> None:
    assert interpolate_string(f"${{{name}:-x}}", {}) == "x"


def test_tree_interpolates_values_but_not_keys() -> None:
    issues: list[InterpolationIssue] = []
    tree = {"${KEEP}": "${A:-1}", "nested": {"list": ["${B:-two}", 3, None, "${C}"]}}
    result = interpolate_tree(tree, {}, issues)
    assert result == {"${KEEP}": 1, "nested": {"list": ["two", 3, None, None]}}
    assert [issue.path for issue in issues] == ["nested.list[3]"]
