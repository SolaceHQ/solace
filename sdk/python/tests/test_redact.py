import pytest

from solace_sdk import REDACTED, redact
from solace_sdk._redact import Sanitizer, shorten


@pytest.mark.parametrize(
    "text, secret",
    [
        ("Authorization: Bearer abcdefghijklmnopqrstuvwxyz", "abcdefghijklmnopqrstuvwxyz"),
        ("curl -H 'Authorization: Basic dXNlcjpwYXNzd29yZA=='", "dXNlcjpwYXNzd29yZA=="),
        ("postgres://app:s3cr3t-pw@db.internal:5432/x", "s3cr3t-pw"),
        ("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dozjgNryP4J3jVmNHl0w5N", "eyJhbGciOiJIUzI1NiJ9"),
        ("key AKIAIOSFODNN7EXAMPLE used", "AKIAIOSFODNN7EXAMPLE"),
        ("gh token ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789", "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"),
        ("sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345", "abcdefghijklmnopqrstuvwxyz012345"),
        ("stripe sk_live_abcdefghijklmnop1234", "sk_live_abcdefghijklmnop1234"),
        ("slack xoxb-1234567890-abcdefghij", "xoxb-1234567890-abcdefghij"),
        ("google AIzaSyA-abcdefghijklmnopqrstuvwxyz12345", "AIzaSyA-abcdefghijklmnopqrstuvwxyz12345"),
        ("solace_ik_" + "Z" * 43, "Z" * 43),
        ('{"password": "hunter2", "user": "me"}', "hunter2"),
        ("DB_PASSWORD=hunter2 ./run", "hunter2"),
        ("api_key: 'abc-123-def'", "abc-123-def"),
        ("https://x.example/cb?access_token=abc123&ok=1", "abc123"),
        ("-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----", "MIIEow"),
    ],
)
def test_common_secret_formats_are_redacted(text, secret):
    out = redact(text)
    assert secret not in out
    assert REDACTED in out


def test_structure_is_kept():
    assert redact('{"password": "hunter2", "user": "me"}') == '{"password": "[REDACTED]", "user": "me"}'
    assert redact("Bearer abcdefghijkl") == "Bearer [REDACTED]"
    assert redact("Authorization: Bearer abcdefghijkl") == "Authorization: Bearer [REDACTED]"
    assert redact("nothing secret here: ls -la /tmp") == "nothing secret here: ls -la /tmp"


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
