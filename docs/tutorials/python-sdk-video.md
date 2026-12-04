# Video: Connect your Python agent to Solace in 7 minutes

The script and demonstration plan for the video that accompanies the Solace Python SDK announcement.
The companion written guide is [python-sdk.md](python-sdk.md). The example project is
[`sdk/python/examples/trip_planner`](../../sdk/python/examples/trip_planner).

Every command, output and screen in this script was run and captured against an isolated Preview
deployment on 4 December 2026.

## Title and thumbnail

- **Title:** "Debug your AI agent's failed runs: Solace Python SDK in 7 minutes"
- **Alternatives:**
  - "Connect any Python agent to Solace (SDK beta walkthrough)"
  - "Why did my agent fail? Tracing tool calls, errors and retries with Solace"
- **Thumbnail text:** large, "WHY DID MY AGENT FAIL?"; small, "Python SDK · 7 min". Visual: the
  Solace investigation's red `book_hotel Failed` row next to the green "Retry of #0" badge.
- **Badge required on the thumbnail or in the first 5 seconds:** "Experimental · invite-only beta".

## Estimated duration

| Section | Target | Script estimate |
| --- | --- | --- |
| 1. Introduction | 30–45 s | 0:40 |
| 2. Setup | 1 min | 1:05 |
| 3. Integration | 2 min | 2:05 |
| 4. Execution | 1 min | 0:55 |
| 5. Investigation | 1–2 min | 1:45 |
| Outro | n/a | 0:15 |
| **Total** | | **about 6:45** (6:30–7:15 depending on pace) |

The estimate assumes about 150 spoken words per minute plus the pauses noted in the script.

## Before recording: set up the demo

1. **Deployment.** Record against a deployment where SDK ingestion is enabled
   (`SOLACE_INGEST_ENABLED=1`) and the recording workspace is in `SOLACE_INGEST_WORKSPACES`. That is a
   Preview deployment today. **Do not enable Production ingestion for the video** without the owner's
   approval. Turning on Vercel's SSO protection bypass for the recording is a settings change: ask
   first, or record in a browser that is signed in to Vercel.
2. **Workspace.** Use a fresh browser profile and open the deployment, so the recording starts in a
   new, empty workspace. Blur or crop the workspace ID and the deployment URL if they should not be
   public.
3. **Terminal.** Use a large font (18 pt or more), a light theme and a clean prompt. Prepare an empty
   folder containing `agent.py`, `requirements.txt` and `.env.example` from the example.
4. **Editor.** Open `agent.py` with line numbers on and folding off.
5. **Key.** Create the key during the recording (section 2) and **revoke it right after**. The key is
   on screen, so blur it in editing.
6. **Dry run.** Run the whole script once. Then delete the workspace (Settings → Delete this
   workspace) and start again in a fresh profile, so the Runs list is empty for the take.

## Script

`[SCREEN]` describes what is shown. `VO` is the voice-over. `[ON-SCREEN TEXT]` is a caption added
in editing.

### 1. Introduction (0:00–0:40)

`[SCREEN]` The Solace investigation of the failed run (prepared beforehand): the summary, the red
`book_hotel Failed` step, the "Retry of #0" badge.

`[ON-SCREEN TEXT]` Solace Python SDK · Experimental · invite-only beta

VO:
> "Your agent ran, something failed, and all you have is a stack trace. Which tool call broke? What
> did it get back? Did it retry? Why did the run stop?
>
> The Solace Python SDK records what your agent does: every run, tool call, output, error and retry.
> Solace then turns that into an investigation: a timeline and a probable root cause, with the
> evidence for each claim.
>
> It's a small library with no dependencies, it works with any Python agent, and by default it sends
> structure, not your data. In the next six minutes we'll connect an agent, run it, and find out why
> it failed."

### 2. Setup (0:40–1:45)

`[SCREEN]` Terminal in the empty folder.

VO:
> "The SDK is in beta and isn't on PyPI yet, so we install it from the Solace GitHub repository,
> pinned to a tested commit."

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -c "import solace_sdk; print(solace_sdk.__version__)"
```

`[SCREEN]` The output `0.1.0rc1`. Show `requirements.txt` for a second.

`[ON-SCREEN TEXT]` Not on PyPI yet · Python 3.9+ · standard library only

`[SCREEN]` Browser: the Solace workspace, then the **SDK** tab. The *Experimental · Invite-only*
badge is visible.

VO:
> "Next, authentication. In your Solace workspace, open the SDK page. You'll see it once your
> workspace is in the beta. Name a key and create it."

`[SCREEN]` Type `trip-planner`, click **Create key**, and the key appears. **Blur it in editing.**

VO:
> "The key is shown once, so copy it now. It can only add events to this workspace. It can't read
> anything, and you can revoke it here at any time. The Quickstart box shows the endpoint for this
> deployment."

`[SCREEN]` Terminal.

```bash
export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=https://<your deployment>
```

VO:
> "Two environment variables, and that's the whole configuration."

### 3. Integration (1:45–3:50)

`[SCREEN]` Editor, `agent.py`, scrolled to the top.

VO:
> "Here's our agent: a trip planner. It checks the weather, searches hotels, asks a model for an
> itinerary and books a hotel. The services are simulated, so you can run it yourself with no other
> keys, and so that something will go wrong."

`[SCREEN]` Highlight `import solace_sdk as solace` and `solace.init(...)`.

VO:
> "Step one: import and initialise, once. Init reads the key and endpoint from the environment. By
> default only structure is sent: names, timings, statuses, error types. Here we opt in to inputs,
> outputs and errors, so the investigation can show them. Captured text is redacted before it
> leaves the process. And we flush every second, because this is a demo."

`[SCREEN]` Highlight `@solace.tool(kind="http")` on `get_weather` and `search_hotels`.

VO:
> "Step two: tools. Add the `solace.tool` decorator, and every call inside a run is recorded, with its
> arguments, return value, timing and status. If the function raises, the call is marked failed and
> the exception is re-raised. Your error handling doesn't change. Notice that the weather service
> drops the first request."

`[SCREEN]` Highlight the `for attempt in range(3)` loop.

VO:
> "Our agent retries, and we add nothing for that. Solace links repeated calls to the same tool."

`[SCREEN]` Highlight `with run.tool("draft_itinerary", kind="llm", ...)` and `call.set_output(...)`.

VO:
> "For code that isn't a function you can decorate, like a model call, use `run.tool` as a context
> manager and set the output."

`[SCREEN]` Highlight the `book_hotel` block and `call.fail(...)`.

VO:
> "Some failures aren't exceptions. The booking API answers fine, but the payment was declined. We
> record the output and mark the call failed ourselves, with an error type, code and message."

`[SCREEN]` Highlight `with solace.run("plan a weekend in Lisbon", ...)` in `main()`.

VO:
> "Step three: wrap the agent in `solace.run`. Everything inside is one run. It ends succeeded, or
> failed if an exception escapes it."

`[SCREEN]` Highlight `solace.flush(timeout=15)` and `solace.stats()`.

VO:
> "Finally, flush before exit, and check what was delivered. The SDK never blocks or raises in your
> code. If something can't be sent, it's counted and reported."

`[ON-SCREEN TEXT]` init() · @tool · run() · run.tool() · call.fail() · flush()

### 4. Execution (3:50–4:45)

`[SCREEN]` Terminal.

```bash
python agent.py
```

`[SCREEN]` The real output:

```text
Booking failed: The card issuer declined the payment.
{
  "flush": {
    "delivered": 12,
    "pending": 0,
    "dropped": 0
  },
  "sent": 12,
  "delivery_retries": 0,
  "dropped": 0,
  "last_error": null
}
```

VO:
> "The booking failed, as planned. Twelve events delivered, none dropped. The delivery retries
> counter is about the SDK resending batches, not our agent's retries. Let's also run the happy
> path."

```bash
python agent.py --happy
```

`[SCREEN]` `Trip booked.` and 12 delivered.

VO:
> "If the key were wrong, you'd see a clear 401 here and the events would be counted as dropped.
> The written guide lists those messages."

### 5. Investigation (4:45–6:30)

`[SCREEN]` Browser: SDK page, scrolled to **Runs**. Two rows, *plan a weekend in Lisbon*: *Ended
(failed)* and *Ended (succeeded)*, 12 events each, delivery *complete*.

VO:
> "Back in Solace, both runs are here, with every event delivered. Let's open the failed one."

`[SCREEN]` Click **Open** on the failed run. The investigation header reads *trip-planner · Python SDK
(experimental)* and *Execution: failed*.

VO:
> "The summary tells us what happened: the run ended with BookingFailed. The probable cause is the
> POST to the booking API, which failed and was never resolved. It also notices that the weather call
> recovered after one failed attempt."

`[SCREEN]` Zoom into **Probable root cause**, *medium confidence · inferred*.

VO:
> "Notice the confidence and the 'inferred' label. Solace tells you this link is inferred from the
> order of events, because the agent didn't record why it stopped. Every claim links to its
> evidence."

`[SCREEN]` The counters: Events 12 · Tool calls 5 · Failures 2 · Retries 1 · Duration 2.1 s. Then
scroll through **Findings (3)**: High "Run ended with an error", High "Unresolved failure" (with
`BookingDeclined CARD_DECLINED`), Low "Recovered failure … identical retry".

VO:
> "Three findings, ranked. Two high: the error and the unresolved booking failure. One low: the
> weather failure was transient, because an identical retry succeeded."

`[SCREEN]` Scroll to **Execution timeline**. Pause on #0 `get_weather` *Failed* ("ConnectionError -
weather.example: connection reset…"), then #1 `get_weather` *Succeeded* with the **Retry of #0**
badge.

VO:
> "The timeline is the run, step by step. Here's the dropped weather request, and here's the retry,
> linked to it, with the same input and the forecast as output."

`[SCREEN]` Scroll through #2 `search_hotels` and #3 `draft_itinerary` (input and output visible),
then stop on #4 `book_hotel` *Failed*: "BookingDeclined CARD_DECLINED - The card issuer declined the
payment.", with the declined response as output, then #5 *Error* "BookingFailed".

VO:
> "The hotel search, the model call with its prompt and answer, and the booking: declined by the card
> issuer, the exact response we recorded. Then the run error. In about a minute we went from 'it
> failed' to which call, what it returned, and what didn't matter."

`[SCREEN]` Briefly show the **Limitations** section.

VO:
> "And Solace is upfront about what it can't see, like anything outside your instrumented code."

### Outro (6:30–6:45)

`[SCREEN]` The written guide, or the example folder on GitHub.

VO:
> "The SDK is in an invite-only beta. The example and a step-by-step guide are linked below. Copy
> the example, swap in your own tools, and send us what you find."

`[ON-SCREEN TEXT]` Example: `sdk/python/examples/trip_planner` · Guide: `docs/tutorials/python-sdk.md`
· Experimental · invite-only

## What to say carefully (not publicly available yet)

The video must not imply any of these:

- **The package is not on PyPI.** Never show `pip install solace-sdk` on its own.
- **The public site has ingestion disabled.** The SDK page does not appear on www.solace.fast today,
  and sending there returns `404 INGEST_DISABLED`. The recording uses a beta-enabled deployment.
- **Keys require an invite.** The workspace must be on the beta allowlist.
- **The repository's default branch has an older SDK.** The pinned commit in `requirements.txt` is
  the tested one.
- **There are no framework integrations.** The SDK is called by hand.
- **The example's services are simulated.** Say so: no real weather, hotel, model or payment API is
  called. "example-model" is a placeholder model name.

Before publishing, check that the pinned commit, the version (`0.1.0rc1`) and the availability
statements are still true. If the SDK reaches PyPI or the public site enables ingestion, re-record
section 2.
