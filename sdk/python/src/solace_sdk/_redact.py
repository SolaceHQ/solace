"""Redaction and shortening of captured text.

Redaction is on by default and runs on every string the SDK sends that could carry data (captured
inputs, outputs, messages, error messages, call targets) and on names. It is pattern-based: it
removes common secret formats but cannot recognise every secret. The Solace server applies the same
patterns again before storing (src/lib/ingest/redact.ts), which is a second pass, not a verification:
both can miss secrets. Content capture therefore stays off by default, and reports say so.
"""
from __future__ import annotations

import logging
import re
from typing import Callable, Iterable, Optional

REDACTED = "[REDACTED]"
WITHHELD = "[WITHHELD: redactor failed]"

# (pattern, replacement). Replacements keep the structure (the key name, the scheme) and drop the secret.
_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # PEM private keys, whole block.
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)", re.S), REDACTED),
    # Authorization headers and similar schemes.
    (re.compile(r"\b(Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1 " + REDACTED),
    # Credentials in URLs: scheme://user:password@host
    (re.compile(r"([a-z][a-z0-9+.-]*://[^/\s:@]+):[^/\s@]+@", re.I), r"\1:" + REDACTED + "@"),
    # JSON Web Tokens.
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}"), REDACTED),
    # Well-known token formats.
    (re.compile(r"\bsolace_ik_[A-Za-z0-9_-]{20,}"), REDACTED),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), REDACTED),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"), REDACTED),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{30,}\b"), REDACTED),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), REDACTED),
    (re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}"), REDACTED),
    (re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b"), REDACTED),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), REDACTED),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b"), REDACTED),
    # key = value / "key": "value" pairs whose name says they are secret.
    (
        re.compile(
            r"""(["']?)\b((?:[A-Za-z0-9_-]*[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|authorization|credentials?|private[_-]?key|session[_-]?id|cookie))\1(\s*[:=]\s*)(["']?)(?!(?:Bearer|Basic|Token|Bot)\s|\[REDACTED\])([^"'\s,;}&]+)\4""",
            re.I,
        ),
        r"\1\2\1\3\4" + REDACTED + r"\4",
    ),
]

Redactor = Callable[[str], str]
log = logging.getLogger("solace")


def redact(text: str, extra: Iterable[Redactor] = ()) -> str:
    """Remove recognisable secrets, then apply the developer's own redactors in order."""
    for pattern, repl in _PATTERNS:
        text = pattern.sub(repl, text)
    for fn in extra:
        text = fn(text)
    return text


def shorten(text: str, limit: int) -> str:
    """Cut text to `limit` characters, saying how much was removed."""
    if len(text) <= limit:
        return text
    kept = limit
    for _ in range(3):  # the marker's length depends on the number it reports
        kept = max(0, limit - len(f"… [{len(text) - kept} more characters]"))
    return text[:kept] + f"… [{len(text) - kept} more characters]"


class Sanitizer:
    """Applies the client's redaction and length settings to outgoing strings.

    It never raises into the agent's code: a value whose repr() fails is replaced by a placeholder,
    and if a custom redactor raises, the text is withheld entirely (it might still hold the secret
    that redactor was meant to remove).
    """

    def __init__(self, enabled: bool, extra: Iterable[Redactor], max_chars: int) -> None:
        self.enabled = enabled
        self.extra = tuple(extra)
        self.max_chars = max_chars
        self._warned = False

    def _apply(self, s: str) -> str:
        try:
            if self.enabled:
                return redact(s, self.extra)
            for fn in self.extra:
                s = fn(s)
            return s
        except Exception as e:
            if not self._warned:
                self._warned = True
                log.warning("solace: a custom redactor raised %s; affected text is withheld (sent as %s).", type(e).__name__, WITHHELD)
            return WITHHELD

    def text(self, value: object, limit: Optional[int] = None) -> str:
        if isinstance(value, str):
            s = value
        else:
            try:
                s = repr(value)
            except Exception:
                s = f"<unrepresentable {type(value).__name__}>"
        return shorten(self._apply(s), min(limit or self.max_chars, self.max_chars))

    def name(self, value: object, limit: int) -> str:
        """Names are structural but chosen by people: redact and cap, never empty."""
        s = self._apply(value if isinstance(value, str) else str(value))
        s = s.strip()[:limit]
        return s or "unnamed"
