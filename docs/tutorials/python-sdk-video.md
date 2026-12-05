# Video: Connect your Python agent to Solace in 7 minutes

The script of the Solace Python SDK tutorial video, with every command shown on screen, so you can
follow along. The written, step-by-step version, with Windows commands throughout, is
[python-sdk.md](python-sdk.md). The example project is
[`sdk/python/examples/trip_planner`](../../sdk/python/examples/trip_planner).

The video was recorded during the invite-only beta, so its on-screen text and narration say
"invite-only". Since 2026-12-05 the SDK is an **experimental public beta** with self-serve sign-up on
www.solace.fast: see [What is not publicly available yet](python-sdk.md#what-is-not-publicly-available-yet).

**Chapters:** 0:00 Introduction · 0:40 Setup · 1:55 Integration · 4:00 Execution · 4:55 Investigation ·
6:40 Next steps

`[SCREEN]` is what is shown, `VO` the voice-over, and `[ON-SCREEN TEXT]` a caption.

## 1. Introduction (0:00–0:40)

`[SCREEN]` The Solace investigation of a failed run: the summary, the red `book_hotel Failed` step and
the "Retry of #0" badge.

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

## 2. Setup (0:40–1:55)

`[SCREEN]` Terminal in an empty folder.

VO:
> "You need Python 3.9 or newer, and Git. First, download the example: an agent, its requirements and
> a settings template. Windows users: every command is in the written guide, in PowerShell."

```bash
BASE=https://raw.githubusercontent.com/SolaceHQ/solace/sdk-v0.1.0rc2/sdk/python/examples/trip_planner
for f in agent.py requirements.txt .env.example; do curl -fsSLO "$BASE/$f"; done
```

`[ON-SCREEN TEXT]` Windows PowerShell commands: docs/tutorials/python-sdk.md

VO:
> "The SDK isn't on PyPI yet, so pip installs it from the Solace GitHub repository, pinned to a
> release tag."

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -c "import solace_sdk; print(solace_sdk.__version__)"
```

`[SCREEN]` The output `0.1.0rc2`.

`[ON-SCREEN TEXT]` Not on PyPI yet · Python 3.9+ · Git required · standard library only

`[SCREEN]` Browser: the Solace workspace, then the **SDK** tab, marked *Experimental · Invite-only*.

VO:
> "Next, authentication. In your Solace workspace, open the SDK page. You'll see keys once your
> workspace is admitted to the beta. Name a key and create it."

`[SCREEN]` Type `trip-planner` and click **Create key**. The key appears (blurred).

VO:
> "The key is shown once, so copy it now. It can only add events to this workspace. It can't read
> anything, and you can revoke it here at any time. And because there are no accounts, create a
> recovery code in Settings, so you can get back in if your cookies are cleared."

`[SCREEN]` Terminal.

```bash
export SOLACE_INGEST_KEY=solace_ik_...
export SOLACE_ENDPOINT=https://<your Solace deployment>
```

VO:
> "Two environment variables, and that's the whole configuration. The Quickstart box on the SDK page
> shows the endpoint."

## 3. Integration (1:55–4:00)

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
> leaves the process."

`[SCREEN]` Highlight `@solace.tool(kind="http")` on `get_weather` and `search_hotels`.

VO:
> "Step two: tools. Add the `solace.tool` decorator, and every call inside a run is recorded, with its
> arguments, return value, timing and status. If the function raises, the call is marked failed and
> the exception is re-raised. Your error handling doesn't change. Notice that the weather service
> drops the first request."

`[SCREEN]` Highlight the `for attempt in range(3)` loop.

VO:
> "Our agent retries with the same arguments, and we add nothing for that: Solace recognises the
> retry and links it to the failed call. If your retries change their arguments, give the call a
> target, like the URL, to keep them linked."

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
> "Events go out in the background, in batches. Before a short script exits, flush sends what's left
> right away and tells us what was delivered. The SDK never blocks or raises in your code. If
> something can't be sent, it's counted and reported."

`[ON-SCREEN TEXT]` init() · @tool · run() · run.tool() · call.fail() · flush()

## 4. Execution (4:00–4:55)

`[SCREEN]` Terminal.

```bash
python agent.py
```

`[SCREEN]` The output:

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

## 5. Investigation (4:55–6:40)

`[SCREEN]` Browser: SDK page, scrolled to **Runs**. Two rows, *plan a weekend in Lisbon*: *Ended
(failed)* and *Ended (succeeded)*, 12 events each, delivery *complete*.

VO:
> "Back in Solace, both runs are here, with every event delivered. Let's open the failed one."

`[SCREEN]` Click **Open** on the failed run. The header reads *trip-planner · Python SDK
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

`[SCREEN]` The counters: Events 12 · Tool calls 5 · Failures 2 · Retries 1. Then **Findings (3)**:
High "Run ended with an error", High "Unresolved failure" (with `BookingDeclined CARD_DECLINED`), Low
"Recovered failure … identical retry".

VO:
> "Three findings, ranked. Two high: the error and the unresolved booking failure. One low: the
> weather failure was transient, because an identical retry succeeded."

`[SCREEN]` **Execution timeline**: #0 `get_weather` *Failed* ("ConnectionError - weather.example:
connection reset…"), then #1 `get_weather` *Succeeded* with the **Retry of #0** badge.

VO:
> "The timeline is the run, step by step. Here's the dropped weather request, and here's the retry,
> linked to it, with the same input and the forecast as output."

`[SCREEN]` #2 `search_hotels` and #3 `draft_itinerary` with inputs and outputs, then #4 `book_hotel`
*Failed*: "BookingDeclined CARD_DECLINED - The card issuer declined the payment.", with the declined
response as output, then #5 *Error* "BookingFailed".

VO:
> "The hotel search, the model call with its prompt and answer, and the booking: declined by the card
> issuer, the exact response we recorded. Then the run error. In about a minute we went from 'it
> failed' to which call, what it returned, and what didn't matter."

`[SCREEN]` The **Limitations** section.

VO:
> "And Solace is upfront about what it can't see, like anything outside your instrumented code."

## 6. Next steps (6:40–6:55)

`[SCREEN]` The written guide.

VO:
> "The SDK is in an invite-only beta. The example and the step-by-step guide, with Windows commands,
> data retention and limits, are linked below. Copy the example, swap in your own tools, and tell us
> what you find."

`[ON-SCREEN TEXT]` Guide: docs/tutorials/python-sdk.md · Example: sdk/python/examples/trip_planner ·
Experimental · invite-only
