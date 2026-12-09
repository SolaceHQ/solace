/**
 * Server-side redaction of ingested content: the same patterns as the Python SDK
 * (sdk/python/src/solace_sdk/_redact.py), applied again on the server as a second layer, because the
 * server cannot verify what a client did. Both implementations are tested against
 * docs/ingest/redaction-cases.json so they cannot drift. Pattern-based: it can miss secrets.
 *
 * Runtime is linear in the input. Two rules (credentials in URLs, and secret key = value pairs) used
 * to be single regular expressions whose unbounded leading part (a URL scheme, a key-name prefix) made
 * the engine retry from every position of a long run of letters, digits, `-` or `_`: quadratic time,
 * about 2.6 s of CPU for one crafted 512 KB ingest batch. They now anchor on their fixed part (`://`,
 * or the secret word followed by `:` or `=`) and check what precedes it with a bounded backward scan.
 * The result is exactly what the old expressions produced (redact.test.ts compares the two on
 * generated inputs), and redact.perf.test.ts keeps the runtime linear.
 */
export const REDACTED = "[REDACTED]";

type Rule = (text: string) => string;
const replace = (re: RegExp, repl: string): Rule => (text) => text.replace(re, repl);

const SCHEME_CHAR = /[a-z0-9+.-]/i;
const LETTER = /[a-z]/i;
const URL_CREDENTIALS = /:\/\/([^/\s:@]+):([^/\s@]+)@/g;

/**
 * Credentials in URLs: scheme://user:password@host keeps the scheme and user, drops the password.
 *
 * Same matches as `/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):[^/\s@]+@/gi`: a `://` qualifies when the run of
 * scheme characters right before it (not reaching into the previous match) contains a letter, because
 * the old expression could then start at that letter. Runs before different `://` are disjoint, since
 * `:` and `/` are not scheme characters, so the backward scans add up to at most the input's length.
 */
function urlCredentials(text: string): string {
  let out = "";
  let last = 0;
  const re = URL_CREDENTIALS;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m.index;
    let letter = false;
    for (let j = at - 1; j >= last && SCHEME_CHAR.test(text[j]); j--) if (LETTER.test(text[j])) letter = true;
    if (!letter) {
      re.lastIndex = at + 1;
      continue;
    }
    out += `${text.slice(last, at)}://${m[1]}:${REDACTED}@`;
    last = re.lastIndex;
  }
  return out + text.slice(last);
}

const SECRET_WORDS = "password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|auth|authorization|credentials?|private[_-]?key|session[_-]?id|cookie";
/** A secret word followed by its separator (an optional closing quote, then `:` or `=`). */
const SECRET_KEY = new RegExp(`(?:${SECRET_WORDS})(?=["']?\\s*[:=])`, "gi");
/** From the secret word on: separator, optional opening quote, the value, the matching closing quote. */
const SECRET_PAIR = new RegExp(`(${SECRET_WORDS})(["']?)(\\s*[:=]\\s*)(["']?)(?!(?:Bearer|Basic|Token|Bot)\\s|\\[REDACTED\\])([^"'\\s,;}&]+)\\4`, "iy");
const NAME_CHAR = /[A-Za-z0-9_-]/;
const WORD_CHAR = /[A-Za-z0-9_]/;
const ALNUM = /[A-Za-z0-9]/;

/**
 * May the secret word at `at` end a key name, as the old expression required? The old expression was
 * `(["']?)\b((?:[A-Za-z0-9_-]*[_-])?(?:<secret words>))\1(\s*[:=]\s*)…`: an optional quote, a word
 * boundary, an optional prefix ending in `_` or `-`, the secret word, and the same quote again.
 *  - Without a quote around the name, that holds exactly when the character before the word is not a
 *    letter or digit (start of text, `_`, `-`, space, punctuation): `DB_PASSWORD`, `x-api-key` and
 *    `token` qualify, `mytoken` does not.
 *  - With a quote, the name must run from just after an identical opening quote: the run of name
 *    characters before the word starts right after that quote, with a word character, and either is
 *    the word itself or ends in `_` or `-`.
 * `last` is where the previous match ended; a name never starts before it.
 */
function keyNameOk(text: string, at: number, quote: string, last: number): boolean {
  if (!quote) return at === 0 || !ALNUM.test(text[at - 1]);
  let start = at;
  while (start > last && NAME_CHAR.test(text[start - 1])) start--;
  if (start - 1 < last || text[start - 1] !== quote || !WORD_CHAR.test(text[start])) return false;
  return start === at || text[at - 1] === "_" || text[at - 1] === "-";
}

/**
 * key = value / "key": "value" pairs whose name says they are secret: keeps the name, quotes and
 * separator, drops the value. Same matches as the old single expression (see keyNameOk).
 */
function secretPairs(text: string): string {
  let out = "";
  let last = 0;
  const find = SECRET_KEY;
  find.lastIndex = 0;
  for (let k = find.exec(text); k; k = find.exec(text)) {
    const at = k.index;
    SECRET_PAIR.lastIndex = at;
    const m = SECRET_PAIR.exec(text);
    if (!m || !keyNameOk(text, at, m[2], last)) {
      find.lastIndex = at + 1;
      continue;
    }
    const [, word, closeQuote, sep, valueQuote] = m;
    out += `${text.slice(last, at)}${word}${closeQuote}${sep}${valueQuote}${REDACTED}${valueQuote}`;
    last = SECRET_PAIR.lastIndex;
    find.lastIndex = last;
  }
  return out + text.slice(last);
}

const RULES: Rule[] = [
  // PEM private keys, whole block.
  replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, REDACTED),
  // Authorization headers and similar schemes.
  replace(/\b(Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`),
  // Credentials in URLs: scheme://user:password@host
  urlCredentials,
  // JSON Web Tokens.
  replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, REDACTED),
  // Well-known token formats.
  replace(/\bsolace_ik_[A-Za-z0-9_-]{20,}/g, REDACTED),
  replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED),
  replace(/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, REDACTED),
  replace(/\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, REDACTED),
  replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED),
  replace(/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, REDACTED),
  replace(/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, REDACTED),
  replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, REDACTED),
  replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, REDACTED),
  // key = value / "key": "value" pairs whose name says they are secret.
  secretPairs,
];

/** Remove recognisable secrets. */
export function redact(text: string): string {
  let out = text;
  for (const rule of RULES) out = rule(out);
  return out;
}
