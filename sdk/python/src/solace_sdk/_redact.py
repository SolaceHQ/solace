"""Redaction and shortening of captured text.

Redaction is on by default and runs on every string the SDK sends that could carry data (captured
inputs, outputs, messages, error messages, call targets) and on names. It is pattern-based: it
removes common secret formats but cannot recognise every secret. The Solace server applies the same
patterns again before storing (src/lib/ingest/redact.ts), which is a second pass, not a verification:
both can miss secrets. Content capture therefore stays off by default, and reports say so.

Runtime is linear in the input. Two rules (credentials in URLs, and secret key = value pairs) used to
be single regular expressions whose unbounded leading part (a URL scheme, a key-name prefix) made the
engine retry from every position of a long run of letters, digits, `-` or `_`: quadratic time. They
now anchor on their fixed part (`://`, or the secret word followed by `:` or `=`) and check what
precedes it with a bounded backward scan. The result is exactly what the old expressions produced
(tests/test_redact.py compares the two on generated inputs).
"""
from __future__ import annotations

import logging
import re
from typing import Callable, Iterable, List, Optional

REDACTED = "[REDACTED]"
WITHHELD = "[WITHHELD: redactor failed]"

Redactor = Callable[[str], str]
log = logging.getLogger("solace")


def _sub(pattern: "re.Pattern[str]", repl: str) -> Redactor:
    return lambda text: pattern.sub(repl, text)


_SCHEME_CHAR = re.compile(r"[a-z0-9+.-]", re.I)
_LETTER = re.compile(r"[a-z]", re.I)
_URL_CREDENTIALS = re.compile(r"://([^/\s:@]+):([^/\s@]+)@")


def _url_credentials(text: str) -> str:
    r"""scheme://user:password@host keeps the scheme and user, drops the password.

    Same matches as ``([a-z][a-z0-9+.-]*://[^/\s:@]+):[^/\s@]+@`` (case-insensitive): a ``://``
    qualifies when the run of scheme characters right before it (not reaching into the previous match)
    contains a letter. Runs before different ``://`` are disjoint, so the scans stay linear.
    """
    out: List[str] = []
    last = 0
    pos = 0
    while True:
        m = _URL_CREDENTIALS.search(text, pos)
        if not m:
            break
        at = m.start()
        j = at - 1
        letter = False
        while j >= last and _SCHEME_CHAR.match(text[j]):
            if _LETTER.match(text[j]):
                letter = True
            j -= 1
        if not letter:
            pos = at + 1
            continue
        out.append(text[last:at])
        out.append("://" + m.group(1) + ":" + REDACTED + "@")
        last = pos = m.end()
    out.append(text[last:])
    return "".join(out)


_SECRET_WORDS = r"password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|authorization|credentials?|private[_-]?key|session[_-]?id|cookie"
# A secret word followed by its separator (an optional closing quote, then `:` or `=`).
_SECRET_KEY = re.compile(r"(?:" + _SECRET_WORDS + r""")(?=["']?\s*[:=])""", re.I)
# From the secret word on: separator, optional opening quote, the value, the matching closing quote.
_SECRET_PAIR = re.compile(
    r"(" + _SECRET_WORDS + r""")(["']?)(\s*[:=]\s*)(["']?)(?!(?:Bearer|Basic|Token|Bot)\s|\[REDACTED\])([^"'\s,;}&]+)\4""",
    re.I,
)
_NAME_CHAR = re.compile(r"[A-Za-z0-9_-]", re.I)
_WORD = re.compile(r"\w")


def _key_name_ok(text: str, at: int, quote: str, last: int) -> bool:
    r"""May the secret word at ``at`` end a key name, as the old expression required?

    The old expression was ``(["']?)\b((?:[A-Za-z0-9_-]*[_-])?(?:<secret words>))\1(\s*[:=]\s*)...``:
    an optional quote, a word boundary, an optional prefix ending in ``_`` or ``-``, the secret word,
    and the same quote again. ``last`` is where the previous match ended; a name never starts before it.
    Word boundaries are Python's (Unicode ``\w``), as in the old expression.
    """
    def word(i: int) -> bool:
        return 0 <= i < len(text) and bool(_WORD.match(text[i]))

    def boundary(i: int) -> bool:
        return word(i - 1) != word(i)

    start = at
    while start > last and _NAME_CHAR.match(text[start - 1]):
        start -= 1
    if quote:
        # The name starts right after an identical opening quote.
        if start - 1 < last or text[start - 1] != quote or not boundary(start):
            return False
        return start == at or text[at - 1] in "_-"
    if boundary(at):
        return True
    return text[at - 1] in "_-" and any(boundary(s) for s in range(start, at))


def _secret_pairs(text: str) -> str:
    """key = value / "key": "value" pairs whose name says they are secret: the value is dropped."""
    out: List[str] = []
    last = 0
    pos = 0
    while True:
        k = _SECRET_KEY.search(text, pos)
        if not k:
            break
        at = k.start()
        m = _SECRET_PAIR.match(text, at)
        if not m or not _key_name_ok(text, at, m.group(2), last):
            pos = at + 1
            continue
        word, close_quote, sep, value_quote = m.group(1, 2, 3, 4)
        out.append(text[last:at])
        out.append(word + close_quote + sep + value_quote + REDACTED + value_quote)
        last = pos = m.end()
    out.append(text[last:])
    return "".join(out)


# In order. Replacements keep the structure (the key name, the scheme) and drop the secret.
_RULES: List[Redactor] = [
    # PEM private keys, whole block.
    _sub(re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)", re.S), REDACTED),
    # Authorization headers and similar schemes.
    _sub(re.compile(r"\b(Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1 " + REDACTED),
    # Credentials in URLs: scheme://user:password@host
    _url_credentials,
    # JSON Web Tokens.
    _sub(re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}"), REDACTED),
    # Well-known token formats.
    _sub(re.compile(r"\bsolace_ik_[A-Za-z0-9_-]{20,}"), REDACTED),
    _sub(re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), REDACTED),
    _sub(re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"), REDACTED),
    _sub(re.compile(r"\bgithub_pat_[A-Za-z0-9_]{30,}\b"), REDACTED),
    _sub(re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), REDACTED),
    _sub(re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}"), REDACTED),
    _sub(re.compile(r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b"), REDACTED),
    _sub(re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), REDACTED),
    _sub(re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b"), REDACTED),
    # key = value / "key": "value" pairs whose name says they are secret.
    _secret_pairs,
]


def redact(text: str, extra: Iterable[Redactor] = ()) -> str:
    """Remove recognisable secrets, then apply the developer's own redactors in order."""
    for rule in _RULES:
        text = rule(text)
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
