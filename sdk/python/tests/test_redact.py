import json
import random
import re
import time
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


# ---- Linear rewrite: identical results to the legacy expressions, and linear runtime ----

# The expressions redaction used until the linear rewrite (commit 9514af5), kept here only as a
# reference. Two of them are quadratic on long runs of name characters.
_LEGACY = [
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)", re.S), REDACTED),
    (re.compile(r"\b(Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1 " + REDACTED),
    (re.compile(r"([a-z][a-z0-9+.-]*://[^/\s:@]+):[^/\s@]+@", re.I), r"\1:" + REDACTED + "@"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}"), REDACTED),
    (re.compile(r"\bsolace_ik_[A-Za-z0-9_-]{20,}"), REDACTED),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), REDACTED),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"), REDACTED),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{30,}\b"), REDACTED),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), REDACTED),
    (re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}"), REDACTED),
    (re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b"), REDACTED),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), REDACTED),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b"), REDACTED),
    (
        re.compile(
            r"""(["']?)\b((?:[A-Za-z0-9_-]*[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|authorization|credentials?|private[_-]?key|session[_-]?id|cookie))\1(\s*[:=]\s*)(["']?)(?!(?:Bearer|Basic|Token|Bot)\s|\[REDACTED\])([^"'\s,;}&]+)\4""",
            re.I,
        ),
        r"\1\2\1\3\4" + REDACTED + r"\4",
    ),
]


def _legacy_redact(text):
    for pattern, repl in _LEGACY:
        text = pattern.sub(repl, text)
    return text


_EDGES = [
    "postgres://app:s3cr3t@db/x", "HTTPS://User:Pw@Example.com", "1://u:p@h", "a1://u:p@h", "+.-://u:p@h", "1a://u:p@h",
    "a://u:p@b://v:q@c", "a://u:p@://v:q@c", "a://u:p:q@h", "a://u@h", "token=abc", "mytoken=abc", "my_token=abc",
    "my-token=abc", "-token=abc", "_token=abc", "--token=abc", "x-api-key: abc", "'token'='abc'", "'token\"='abc'",
    "\"my_token\": \"abc\"", "'-token'='abc'", "'_token'='abc'", "'mytoken'='abc'", "'token=abc", "token'=abc",
    "token='abc", "token='abc'x", "token = Bearer abcdefghijkl", "token=[REDACTED]", "password=a password=b",
    "password=a'password=b", "password=password=x", "secretoken=abc", "auth=x&token=y", "SESSION-ID=abc; cookie=def",
    # Non-ASCII: Python's \w and case-insensitive classes differ from JavaScript's; the rewrite keeps Python's.
    "é-token=abc", "é_token=abc", "étoken=abc", "ſ-token=abc", "Kſ://u:p@h", "é://u:p@h", "'é_token'='abc'",
]


@pytest.mark.parametrize("text", _EDGES)
def test_linear_redaction_matches_the_legacy_expressions(text):
    assert redact(text) == _legacy_redact(text)


def test_linear_redaction_matches_the_legacy_expressions_on_generated_inputs():
    rnd = random.Random(20261208)
    pieces = [
        "a", "Z", "q", "7", "_", "-", "+", ".", ":", "/", "//", "://", "@", " ", "\t", "\n", "'", '"', "=", ",", ";", "}",
        "&", "?", "é", "ſ", "\u212a", "password", "PASSWORD", "Passwd", "pwd", "secret", "token", "TOKEN", "api_key",
        "api-key", "apikey", "access_key", "auth", "authorization", "credential", "credentials", "private-key",
        "session_id", "cookie", "mytoken", "db_", "https", "postgres", "x1+y.z", "user", "pa:ss", "Bearer ", "[REDACTED]",
    ]
    mismatches = []
    for _ in range(20_000):
        text = "".join(rnd.choice(pieces) for _ in range(rnd.randint(1, 24)))
        if redact(text) != _legacy_redact(text):
            mismatches.append(text)
    assert mismatches[:5] == []


_ADVERSARIAL = {
    "letters": "a",
    "letters and hyphens": "a-",
    "letters and underscores": "a_",
    "name characters": "a-b_c",
    "repeated schemes": "x://",
    "repeated user:password pieces": "u:",
    "repeated secret words": "password_",
    "repeated keys without values": "token=",
    "repeated quoted keys": "'token'",
}


@pytest.mark.parametrize("name", list(_ADVERSARIAL))
def test_redaction_runtime_is_linear(name):
    # Before the rewrite, 64,000 letters took several seconds here; linear code needs a few milliseconds.
    unit = _ADVERSARIAL[name]
    text = ("x://" if name == "repeated user:password pieces" else "") + unit * (64_000 // len(unit)) + "="
    redact(text[:1_000])
    t = time.perf_counter()
    redact(text)
    assert time.perf_counter() - t < 0.5
