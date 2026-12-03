/**
 * Investigation analysis: turns a reconstructed timeline into findings, an outcome and a root cause.
 * Pure and deterministic. The framework:
 *
 *  1. Operations and incidents. Calls with the same tool and target are one operation. A failed call
 *     opens an incident on its operation; later attempts join it until one succeeds (recovered) or the
 *     record ends (unresolved). Every failed call belongs to exactly one incident, so one problem
 *     produces one finding however many attempts it took.
 *  2. Failure categories. From recorded fields first (rejection, agent error, timeout, exit code), then
 *     from output text (permission, not found, network, test failure), with confidence to match.
 *  3. Recovery types. Identical input with nothing in between (blind retry), different input (changed
 *     retry), or other actions in between (fixed then re-ran).
 *  4. Findings, one per problem, severity from impact on the run, each with a recommendation.
 *     The agent's own HIGH risk flag is folded into the finding for that call when there is one.
 *  5. Outcome and root cause. The latest unresolved failure before an error ending is the probable
 *     cause; the link is temporal, so it is always reported as inferred.
 */
import type { Confidence, FailureCategory, Finding, NoteStep, OutcomeStatus, Recovery, RootCause, Severity, ToolStep } from "./types";

/**
 * The few conventions that differ between ingestion sources, supplied by each source's adapter
 * (for OpenHands: adapters/openhands.ts). Everything else in this module is source-independent.
 */
export interface AnalysisProfile {
  /** A call that runs a shell command: exit codes and test commands are read from it, and it reads as a command in prose. */
  isShellStep(step: ToolStep): boolean;
  /** A note that reports the run itself ending in an error (not the result of one call). */
  isRunError(note: NoteStep): boolean;
  /** Whether the run's recorded final status means it did not finish normally. */
  isFailedStatus(status: string | null): boolean;
  /**
   * Whether the run is known to have ended. When it is not (and nothing failed), the outcome is
   * "unknown" rather than "completed". OpenHands: always (its status is read after the fact).
   */
  hasEnded(status: string | null): boolean;
  /** What the source calls a run in prose ("conversation" for OpenHands). */
  runNoun: string;
}

// ---------------------------------------------------------------- categories

const TEST_COMMAND = /\b((npm|pnpm|yarn|bun)\s+(run\s+)?test|npx\s+(jest|vitest|mocha|playwright)|jest|vitest|pytest|python\s+-m\s+(pytest|unittest)|go\s+test|cargo\s+test|mvn\s+(\S+\s+)*test|gradle\w*\s+test|rspec|phpunit|dotnet\s+test|make\s+test)\b/i;

export interface Classified {
  category: FailureCategory;
  confidence: Confidence;
}

/** Why a call failed. Recorded fields give high confidence; matching output text gives medium. */
export function classifyFailure(s: ToolStep, profile: AnalysisProfile): Classified {
  if (s.status === "rejected") return { category: "rejected", confidence: "high" };
  const failure = s.failure ?? "";
  const text = `${failure}\n${s.output ?? ""}`;
  if (failure.startsWith("Agent error")) return { category: "agent-error", confidence: "high" };
  if (/timed out/i.test(failure)) return { category: "timeout", confidence: "high" };
  if (/permission denied|\bEACCES\b|\bEPERM\b|operation not permitted|read-only file system|access is denied/i.test(text)) return { category: "permission", confidence: "medium" };
  if (/no such file|\bENOENT\b|command not found|does not exist|cannot find|not found/i.test(text)) return { category: "not-found", confidence: "medium" };
  if (/\bECONNREFUSED\b|\bENOTFOUND\b|\bETIMEDOUT\b|getaddrinfo|connection (refused|reset)|network is unreachable/i.test(text)) return { category: "network", confidence: "medium" };
  if (profile.isShellStep(s) && s.target && TEST_COMMAND.test(s.target) && /exited with code/.test(failure))
    return { category: "test-failure", confidence: /\bfail(ed|ing|ures?)?\b/i.test(s.output ?? "") ? "high" : "medium" };
  if (/exited with code/.test(failure)) return { category: "command-failed", confidence: "high" };
  return { category: "tool-error", confidence: "high" };
}

const CATEGORY_TEXT: Record<FailureCategory, string> = {
  permission: "permission denied",
  "not-found": "not found",
  timeout: "timed out",
  network: "network error",
  "test-failure": "tests failed",
  "command-failed": "command failed",
  "tool-error": "tool error",
  "agent-error": "agent error",
  rejected: "rejected",
};

/** First meaningful line of a call's output, for quoting. */
function firstLine(s: ToolStep): string | null {
  const line = (s.output ?? "").split("\n").map((l) => l.trim()).find(Boolean);
  return line ? (line.length > 160 ? `${line.slice(0, 160)}…` : line) : null;
}

/** How a call reads in prose: a command, an editor operation on a path, or the tool. */
function describeStep(s: ToolStep, profile: AnalysisProfile): string {
  if (!s.target) return `the ${s.tool} call`;
  const op = /^(\w+) (\/\S.*)$/.exec(s.target);
  return op && !profile.isShellStep(s) ? `\`${op[1]}\` on \`${op[2]}\`` : `\`${s.target}\``;
}
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const ref = (s: ToolStep) => `step #${s.seq}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- incidents

export interface Incident {
  key: string;
  attempts: ToolStep[];
  /** Failed (or rejected) attempts, in order. */
  failures: ToolStep[];
  /** The successful attempt that closed the incident, if any. */
  recoveredBy: ToolStep | null;
  recovery: Recovery | null;
  /** All failed attempts sent exactly the same input. */
  identicalAttempts: boolean;
  classified: Classified;
}

const opKey = (s: ToolStep) => `${s.tool}\u0000${s.target ?? s.input ?? s.fingerprint ?? s.id}`;

/** Group failed calls into incidents on their operation (see the module comment). Also sets retryOf. */
export function incidentsOf(steps: ToolStep[], profile: AnalysisProfile): Incident[] {
  const open = new Map<string, Incident>();
  const all: Incident[] = [];
  for (const s of steps) {
    s.retryOf = null;
    const key = opKey(s);
    const inc = open.get(key);
    if (inc) {
      s.retryOf = inc.attempts[inc.attempts.length - 1].id;
      inc.attempts.push(s);
      if (s.status === "succeeded") {
        inc.recoveredBy = s;
        open.delete(key);
      } else if (s.status === "failed") inc.failures.push(s);
      continue;
    }
    if (s.status === "failed") {
      const fresh: Incident = { key, attempts: [s], failures: [s], recoveredBy: null, recovery: null, identicalAttempts: true, classified: classifyFailure(s, profile) };
      open.set(key, fresh);
      all.push(fresh);
    }
  }
  for (const inc of all) {
    const inputs = inc.attempts.map((a) => a.input ?? a.fingerprint ?? "");
    inc.identicalAttempts = inputs.every((x) => x === inputs[0]);
    // The category of the last failure is what the agent was left with.
    inc.classified = classifyFailure(inc.failures[inc.failures.length - 1], profile);
    if (inc.recoveredBy) {
      const first = inc.attempts[0].seq;
      const last = inc.recoveredBy.seq;
      const between = steps.some((x) => x.seq > first && x.seq < last && opKey(x) !== inc.key);
      inc.recovery = !inc.identicalAttempts ? "changed-retry" : between ? "fixed-then-rerun" : "blind-retry";
    }
  }
  return all;
}

// ---------------------------------------------------------------- recommendations

function recommendFor(c: FailureCategory, s: ToolStep, unresolved: boolean, profile: AnalysisProfile): string {
  const t = describeStep(s, profile);
  switch (c) {
    case "permission":
      return `Check the ownership and permissions of ${s.target ? `\`${s.target.split(" ").pop()}\`` : "the target"} in the agent's sandbox before the run. Instruct the agent to inspect the cause of a permission error (for example \`ls -l\`) instead of repeating the same call.`;
    case "not-found":
      return `Confirm the path or command exists in the agent's environment (working directory, installed tools). Have the agent list the directory or check the command before retrying.`;
    case "timeout":
      return `Find out why ${t} was slow (large inputs, a hung process, waiting for input). Raise the tool's timeout only if the work is legitimately long.`;
    case "network":
      return `Check that the sandbox can reach the host the call needed (network policy, DNS, the service being up). Retrying will not help until it can.`;
    case "test-failure":
      return unresolved
        ? `Read the failing test output in ${ref(s)} and fix the cause. Make "tests pass" an explicit completion criterion so the agent fixes failures before it stops.`
        : `The tests passed on a later run. Check that the change between runs fixed the cause rather than masking it (skipped or loosened tests).`;
    case "command-failed":
      return `Read the command output in ${ref(s)} to see why it failed, and make sure the agent checks exit codes before moving on.`;
    case "agent-error":
      return `The tool call itself errored inside the agent (no command ran). Check that the tool is available and configured for this agent.`;
    case "rejected":
      return `Decide whether this action should be allowed. If it should, adjust the confirmation policy; if not, tell the agent what to do instead so it does not keep proposing it.`;
    default:
      return `Read the tool output in ${ref(s)} to see what went wrong.`;
  }
}

// ---------------------------------------------------------------- findings

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const CONF: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
/** The weaker of two confidences: a conclusion is only as strong as its weakest input. */
const lower = (a: Confidence, b: Confidence): Confidence => (CONF[a] > CONF[b] ? a : b);

export interface Analysis {
  findings: Finding[];
  outcome: { status: OutcomeStatus; text: string };
  rootCause: RootCause | null;
  summary: string;
  retries: number;
}

export function analyse(steps: ToolStep[], notes: NoteStep[], executionStatus: string | null, profile: AnalysisProfile): Analysis {
  const ev = (s: ToolStep) => [s.actionEventId, s.resultEventId].filter((x): x is string => !!x);
  const describe = (s: ToolStep) => describeStep(s, profile);
  const recommend = (c: FailureCategory, s: ToolStep, unresolved: boolean) => recommendFor(c, s, unresolved, profile);
  const incidents = incidentsOf(steps, profile);
  const errorNotes = notes.filter((n) => profile.isRunError(n));
  const runFailed = errorNotes.length > 0 || profile.isFailedStatus(executionStatus);
  const unresolved = incidents.filter((i) => !i.recoveredBy);
  const rejected = steps.filter((s) => s.status === "rejected");

  // The probable cause of an error ending: the latest unresolved failure (or rejection) before it.
  const endSeq = errorNotes.length ? errorNotes[0].seq : Infinity;
  const causeCandidates: { step: ToolStep; incident: Incident | null }[] = [
    ...unresolved.map((i) => ({ step: i.failures[i.failures.length - 1], incident: i })),
    ...rejected.map((s) => ({ step: s, incident: null })),
  ].filter((c) => c.step.seq < endSeq);
  const cause = runFailed ? causeCandidates.sort((a, b) => b.step.seq - a.step.seq)[0] ?? null : null;

  type Draft = Omit<Finding, "id" | "related"> & { key: string; relatedKeys: string[]; order: number };
  const drafts: Draft[] = [];
  const covered = new Set<string>(); // step ids already explained by a finding

  // 1. Unresolved failures: one per incident.
  for (const inc of unresolved) {
    const last = inc.failures[inc.failures.length - 1];
    const { category, confidence } = inc.classified;
    const after = steps.filter((s) => s.seq > last.seq);
    const isCause = cause?.incident === inc;
    const quote = firstLine(last);
    const attempts = inc.failures.length;
    const parts = [
      `${describe(last)} failed${attempts > 1 ? ` ${times(attempts)}${inc.identicalAttempts ? " with identical input" : ""}` : ""}${quote && !last.failure?.includes(quote) ? `: "${quote}"` : ` (${CATEGORY_TEXT[category]})`}.`,
      last.failure ? `${last.failure}.` : "",
      after.length === 0
        ? "It was the last recorded tool call: nothing was attempted afterwards."
        : `${plural(after.length, "further tool call")} followed, none of which re-ran it successfully.`,
    ];
    const risky = inc.attempts.find((a) => a.riskFlag === "HIGH");
    if (risky) parts.push(`The agent itself rated this call HIGH risk (${ref(risky)}).`);
    drafts.push({
      key: `inc:${inc.key}`,
      order: last.seq,
      rule: "unresolved-failure",
      severity: isCause || (runFailed && after.length === 0) ? "high" : "medium",
      confidence: lower("high", confidence),
      basis: confidence === "high" ? "recorded" : "inferred",
      title: `${describe(last)} failed${attempts > 1 ? ` ${times(attempts)}` : ""} (${CATEGORY_TEXT[category]}) and was never resolved`,
      detail: parts.filter(Boolean).join(" "),
      recommendation: recommend(category, last, true),
      category,
      steps: inc.attempts.map((a) => a.id),
      events: inc.attempts.flatMap(ev),
      relatedKeys: [],
    });
    inc.attempts.forEach((a) => covered.add(a.id));
  }

  // 2. Recovered failures: one per incident, with how it was recovered.
  for (const inc of incidents.filter((i) => i.recoveredBy)) {
    const ok = inc.recoveredBy!;
    const first = inc.failures[0];
    const { category, confidence } = inc.classified;
    const n = inc.failures.length;
    const deterministic = category === "permission" || category === "not-found";
    const suspicious = inc.recovery === "blind-retry" && deterministic;
    const wasted = inc.recovery === "blind-retry" && n >= 2;
    const how: Record<Recovery, string> = {
      "blind-retry": `An identical call succeeded on attempt ${n + 1} with nothing else done in between, so the call itself was not the problem.${deterministic ? ` A ${CATEGORY_TEXT[category]} error does not normally clear on its own: something outside the agent's recorded actions changed (permissions, a lock, another process), or the error is intermittent.` : " The failure was transient."}`,
      "changed-retry": `The agent changed the call's input and attempt ${n + 1} succeeded.`,
      "fixed-then-rerun": `The agent did other work in between and the same call then succeeded (attempt ${n + 1}), consistent with it fixing the cause first.`,
    };
    const quote = firstLine(first);
    drafts.push({
      key: `inc:${inc.key}`,
      order: first.seq,
      rule: "recovered-failure",
      severity: suspicious || wasted ? "medium" : "low",
      confidence: lower("medium", confidence), // grouping attempts into one incident is an inference
      basis: "inferred",
      title: `${describe(first)} failed ${times(n)} (${CATEGORY_TEXT[category]}) before succeeding${inc.recovery === "blind-retry" ? " on an identical retry" : ""}`,
      detail: `${quote ? `"${quote}". ` : ""}${how[inc.recovery!]}${n >= 2 ? ` ${plural(n, "attempt")} ${n === 1 ? "was" : "were"} spent on the failure.` : ""}`,
      recommendation:
        inc.recovery === "blind-retry"
          ? `${deterministic ? `Find what changed between ${ref(inc.failures[n - 1])} and ${ref(ok)}. ` : ""}${recommend(category, first, false)}${wasted ? " Limit identical retries (for example one retry, then a different approach) so failures do not consume the iteration budget." : ""}`
          : inc.recovery === "fixed-then-rerun"
            ? `No action needed beyond confirming the fix. ${category === "test-failure" ? recommend(category, first, false) : ""}`.trim()
            : null,
      category,
      recovery: inc.recovery!,
      steps: inc.attempts.map((a) => a.id),
      events: inc.attempts.flatMap(ev),
      relatedKeys: [],
    });
    inc.attempts.forEach((a) => covered.add(a.id));
  }

  // 3. Rejections (not failures of the agent's call, but blocked actions).
  for (const s of rejected) {
    const isCause = cause?.step === s;
    drafts.push({
      key: `rej:${s.id}`,
      order: s.seq,
      rule: "rejected-action",
      severity: isCause ? "high" : "medium",
      confidence: "high",
      basis: "recorded",
      title: `${describe(s)} was blocked before it ran`,
      detail: `${s.failure ?? "Rejected."}${s.riskFlag === "HIGH" ? ` The agent had rated it HIGH risk.` : ""}`,
      recommendation: recommend("rejected", s, true),
      category: "rejected",
      steps: [s.id],
      events: ev(s),
      relatedKeys: [],
    });
    covered.add(s.id);
  }

  // 4. The run ending with an error, linked to its probable cause.
  if (errorNotes.length) {
    const n = errorNotes[0];
    const code = n.text.split(":")[0];
    const failedAttempts = steps.filter((s) => s.status === "failed").length;
    const iterationLimit = /iteration|max.?steps|budget/i.test(n.text);
    const causeText = cause
      ? ` The last unresolved problem before it was ${describe(cause.step)} (${ref(cause.step)}, ${CATEGORY_TEXT[cause.incident?.classified.category ?? "rejected"]}).`
      : " No failed tool call precedes it in the recorded events, so its cause is not visible here.";
    drafts.push({
      key: "end",
      order: -1, // the headline: listed before its cause
      rule: "run-ended-with-error",
      severity: "high",
      confidence: "high",
      basis: "recorded",
      title: `The run ended with an error: ${code}`,
      detail: `${n.text}${causeText}${iterationLimit && failedAttempts ? ` ${failedAttempts} of the run's ${plural(steps.length, "tool call")} failed; failed attempts count toward the same limit.` : ""}${errorNotes.length > 1 ? ` ${errorNotes.length - 1} further error event${errorNotes.length > 2 ? "s" : ""} followed.` : ""}`,
      recommendation: iterationLimit
        ? cause
          ? `Fix the cause first (see the linked finding). Raise the iteration limit only if the remaining work was legitimate, and cap identical retries so failures do not use up the budget.`
          : `Raise the iteration limit, or split the task into smaller steps.`
        : cause
          ? `Start from the linked finding: the error followed it.`
          : `Check the agent server's logs for this ${profile.runNoun} around ${n.at ?? "the end of the run"}.`,
      steps: [...errorNotes.map((x) => x.id), ...(cause ? [cause.step.id] : [])],
      events: [...errorNotes.map((x) => x.eventId), ...(cause ? ev(cause.step) : [])],
      relatedKeys: cause ? [cause.incident ? `inc:${cause.incident.key}` : `rej:${cause.step.id}`] : [],
    });
  }

  // 5. The same kind of failure across different operations: a pattern, not a one-off.
  const byCategory = new Map<FailureCategory, Incident[]>();
  for (const inc of incidents) byCategory.set(inc.classified.category, [...(byCategory.get(inc.classified.category) ?? []), inc]);
  for (const [category, list] of byCategory) {
    if (list.length < 2 || category === "tool-error" || category === "command-failed") continue;
    drafts.push({
      key: `pat:${category}`,
      order: list[0].attempts[0].seq,
      rule: "recurring-failure-pattern",
      severity: "medium",
      confidence: "medium",
      basis: "inferred",
      title: `${CATEGORY_TEXT[category][0].toUpperCase()}${CATEGORY_TEXT[category].slice(1)} on ${list.length} different operations`,
      detail: `The same kind of failure hit ${list.map((i) => describe(i.attempts[0])).join(", ")}. A shared cause in the environment is more likely than separate mistakes.`,
      recommendation: `Fix it once at the environment level. ${recommend(category, list[0].attempts[0], true)}`,
      category,
      steps: list.flatMap((i) => i.attempts.map((a) => a.id)),
      events: list.flatMap((i) => i.attempts.flatMap(ev)),
      relatedKeys: list.map((i) => `inc:${i.key}`),
    });
  }

  // 6. HIGH risk calls not already explained by another finding.
  for (const s of steps.filter((x) => x.riskFlag === "HIGH" && !covered.has(x.id))) {
    drafts.push({
      key: `risk:${s.id}`,
      order: s.seq,
      rule: "high-risk-action",
      severity: s.status === "succeeded" ? "medium" : "low",
      confidence: "high",
      basis: "recorded",
      title: `${describe(s)} ran although the agent rated it HIGH risk`,
      detail: `OpenHands recorded security_risk = HIGH for this call and it ${s.status === "succeeded" ? "ran to completion" : `ended as "${s.status}"`}. The rating is the agent's own assessment.`,
      recommendation: "Review what the call did. If calls like this should need approval, require confirmation for HIGH risk actions.",
      steps: [s.id],
      events: ev(s),
      relatedKeys: [],
    });
  }

  // 7. Calls without a recorded result.
  const pending = steps.filter((x) => x.status === "no-result");
  if (pending.length)
    drafts.push({
      key: "pending",
      order: pending[0].seq,
      rule: "missing-result",
      severity: runFailed ? "medium" : "low",
      confidence: "medium",
      basis: "inferred",
      title: `${plural(pending.length, "tool call")} ${pending.length === 1 ? "has" : "have"} no recorded result`,
      detail: `No result event was found for ${pending.map(describe).join(", ")}. ${runFailed ? "The run ended with an error, so they were probably abandoned." : "They may still have been running when the events were read."}`,
      recommendation: runFailed ? "Treat their effects as unknown: check the workspace for partial changes." : `Investigate again once the ${profile.runNoun} has finished.`,
      steps: pending.map((s) => s.id),
      events: pending.flatMap(ev),
      relatedKeys: [],
    });

  drafts.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.order - b.order);
  const idOf = new Map(drafts.map((d, i) => [d.key, `f${i + 1}`]));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- `order` is only for sorting
  const findings: Finding[] = drafts.map(({ key, relatedKeys, order, ...d }) => ({
    ...d,
    id: idOf.get(key)!,
    related: relatedKeys.map((k) => idOf.get(k)).filter((x): x is string => !!x),
  }));
  // Links are two-way: the cause also points at the run error it led to.
  for (const f of findings) for (const r of f.related) {
    const other = findings.find((x) => x.id === r);
    if (other && !other.related.includes(f.id)) other.related.push(f.id);
  }

  // Outcome and root cause.
  const finalUnresolved = unresolved.length + rejected.length;
  const status: OutcomeStatus = runFailed ? "failed" : (steps.length === 0 && !executionStatus) || !profile.hasEnded(executionStatus) ? "unknown" : finalUnresolved ? "completed-with-unresolved-failures" : "completed";
  const outcomeText = {
    failed: errorNotes.length ? `The run ended with an error (${errorNotes[0].text.split(":")[0]}).` : `The run's recorded status is "${executionStatus}".`,
    completed: steps.length ? "The run finished and every failed call was eventually resolved." : "The run finished without tool calls.",
    "completed-with-unresolved-failures": `The run finished, but ${plural(finalUnresolved, "failed or blocked operation")} ${finalUnresolved === 1 ? "was" : "were"} never resolved.`,
    unknown: "No outcome was recorded.",
  }[status];

  let rootCause: RootCause | null = null;
  if (runFailed) {
    if (cause) {
      const s = cause.step;
      const inc = cause.incident;
      const quote = firstLine(s);
      const after = steps.filter((x) => x.seq > s.seq).length;
      rootCause = {
        statement: `${describe(s)} ${s.status === "rejected" ? "was blocked" : `failed at ${ref(s)} (${CATEGORY_TEXT[inc!.classified.category]}${quote ? `: "${quote}"` : ""})`}${s.status === "rejected" ? ` at ${ref(s)}` : ""}${inc && inc.failures.length > 1 ? ` after ${inc.failures.length} attempts` : ""}, ${after ? `and ${plural(after, "later call")} did not resolve it` : "and the agent took no further action"}. ${errorNotes.length ? `The run then ended with ${errorNotes[0].text.split(":")[0]}.` : `The run's recorded status is "${executionStatus}".`} The link between the two is inferred from their order: the agent does not record why it stopped.`,
        confidence: after === 0 ? "medium" : "low",
        steps: [s.id, ...errorNotes.map((n) => n.id)],
        events: [...ev(s), ...errorNotes.map((n) => n.eventId)],
        findingId: idOf.get(inc ? `inc:${inc.key}` : `rej:${s.id}`) ?? null,
      };
    } else {
      rootCause = {
        statement: `No failed or blocked tool call precedes the error, so its cause is not visible in the recorded events.${errorNotes.length ? ` The error reported was: ${errorNotes[0].text}` : ""}`,
        confidence: "low",
        steps: errorNotes.map((n) => n.id),
        events: errorNotes.map((n) => n.eventId),
        findingId: idOf.get("end") ?? null,
      };
    }
  }

  // Summary: outcome first, then what mattered.
  const failures = steps.filter((s) => s.status === "failed").length;
  const recovered = incidents.filter((i) => i.recoveredBy);
  const parts = [outcomeText];
  if (cause) parts.push(`Probable cause: ${describe(cause.step)} ${cause.step.status === "rejected" ? "was blocked" : `failed (${CATEGORY_TEXT[cause.incident!.classified.category]})`} and was not resolved.`);
  else if (unresolved.length) parts.push(`Unresolved: ${unresolved.map((i) => describe(i.attempts[0])).join(", ")}.`);
  if (recovered.length) parts.push(`Recovered: ${recovered.map((i) => `${describe(i.attempts[0])} after ${plural(i.failures.length, "failed attempt")}`).join("; ")}.`);
  parts.push(steps.length ? `${plural(steps.length, "tool call")}, ${failures} failed.` : "No tool calls were recorded.");

  return { findings, outcome: { status, text: outcomeText }, rootCause, summary: parts.join(" "), retries: steps.filter((s) => s.retryOf).length };
}

