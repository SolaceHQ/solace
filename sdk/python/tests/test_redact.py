import json
from pathlib import Path

import pytest

from solace_sdk import REDACTED, redact
from solace_sdk._redact import Sanitizer, shorten

# Shared with the server's redactor (src/lib/ingest/redact.test.ts), so the two cannot drift.
CASES = json.loads((Path(__file__).resolve().parents[3] / "docs" / "ingest" / "redaction-cases.json").read_text())


@pytest.mark.parametrize("text, secret", CASES["removed"])
def test_common_secret_formats_are_redacted(text, secret):
    out = redact(text)
    assert secret not in out
    assert REDACTED in out


@pytest.mark.parametrize("text, expected", CASES["exact"])
def test_structure_is_kept(text, expected):
    assert redact(text) == expected


def test_custom_redactors_run_after_the_builtins_and_can_be_used_alone():
    mask_ids = lambda s: s.replace("cust_42", "[CUSTOMER]")
    assert Sanitizer(True, [mask_ids], 100).text("cust_42 token=abc") == "[CUSTOMER] token=[REDACTED]"
    assert Sanitizer(False, [mask_ids], 100).text("cust_42 token=abc") == "[CUSTOMER] token=abc"


def test_shorten_says_how_much_was_cut():
    assert shorten("abc", 10) == "abc"
    out = shorten("x" * 500, 100)
    kept = out.index("…")
    assert len(out) <= 100 and out.endswith(f"[{500 - kept} more characters]")


def test_names_are_capped_and_never_empty():
    s = Sanitizer(True, [], 100)
    assert s.name("  ", 10) == "unnamed"
    assert s.name("deploy with token=abc", 200) == "deploy with token=[REDACTED]"
    assert len(s.name("n" * 500, 100)) == 100
