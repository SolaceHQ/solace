"""Trip planner: a small Python AI agent connected to Solace with the Solace SDK.

The agent plans a weekend trip: it checks the weather (the weather service drops the first request, so
the agent retries), searches hotels, asks a language model to draft an itinerary, and books a hotel.
By default the booking is declined, so the run fails and Solace has something to investigate. Run it
with --happy for a run where everything succeeds.

Every external service is simulated, so you need no API keys besides your Solace ingestion key, and
the run is the same every time. Replace the simulated functions with your own code: the Solace calls
stay the same.

    export SOLACE_INGEST_KEY=solace_ik_...           # from the SDK page of your Solace workspace
    export SOLACE_ENDPOINT=https://<your Solace deployment>
    python agent.py              # booking declined: the run fails
    python agent.py --happy      # everything succeeds

In Windows PowerShell, set the variables with $env:SOLACE_INGEST_KEY = "solace_ik_..." and
$env:SOLACE_ENDPOINT = "https://<your Solace deployment>".

Exits 0 when every event reached Solace, 1 otherwise (the reason is printed).
"""
import json
import sys
import time

import solace_sdk as solace

# --------------------------------------------------------------------------------------------------
# 1. Configure the SDK once, at start-up.
#    The key and endpoint come from SOLACE_INGEST_KEY and SOLACE_ENDPOINT.
#    Content capture is OFF by default (only structure is sent). Here we opt in to inputs, outputs and
#    error messages so the investigation shows them. Captured text is redacted before it is sent.
#    Events are sent in the background in batches (at most every 10 s in the beta); solace.flush() at
#    the end sends what is left at once.
# --------------------------------------------------------------------------------------------------
solace.init(
    agent="trip-planner",
    capture={"inputs", "outputs", "errors"},
)


class BookingFailed(Exception):
    pass


# --------------------------------------------------------------------------------------------------
# 2. Tools. @solace.tool records every call made inside a run: name, kind, timing, status, and (because
#    capture is on) the arguments as input and the return value as output. An exception marks the call
#    failed and is re-raised, so your error handling does not change.
# --------------------------------------------------------------------------------------------------
_weather_outage = {"left": 1}  # the first weather request fails, to show a retry


@solace.tool(kind="http")
def get_weather(city: str) -> dict:
    time.sleep(0.2)
    if _weather_outage["left"]:
        _weather_outage["left"] -= 1
        raise ConnectionError(f"weather.example: connection reset while fetching {city}")
    return {"city": city, "forecast": "sunny", "high_c": 24}


@solace.tool(kind="http")
def search_hotels(city: str, max_price: int) -> list:
    time.sleep(0.3)
    return [{"name": "Harbour View", "price": 140}, {"name": "Old Town Inn", "price": 110}]


def call_llm(prompt: str) -> str:
    """Stand-in for your model call (OpenAI, Anthropic, a local model...)."""
    time.sleep(0.5)
    return "Day 1: harbour walk and seafood dinner. Day 2: old town museums, back by 6 pm."


def book_hotel(hotel: str, happy: bool) -> dict:
    """Stand-in for a booking API. Returns the API's JSON response."""
    time.sleep(0.4)
    if happy:
        return {"status": "confirmed", "reference": "BK-20417"}
    return {"status": "declined", "code": "CARD_DECLINED", "detail": "The card issuer declined the payment."}


# --------------------------------------------------------------------------------------------------
# 3. The agent. Everything inside `with solace.run(...)` belongs to one run. The run ends "succeeded"
#    when the block completes and "failed" when an exception escapes it.
# --------------------------------------------------------------------------------------------------
def plan_trip(run: solace.Run, city: str, happy: bool) -> None:
    run.message("user", f"Plan a weekend in {city} and book a hotel under 150 EUR.")  # sent only if "messages" is captured

    # Retry pattern: the same tool called again with the same arguments after a failure. Solace links
    # the calls ("Retry of #0"). With different arguments, give the call a target to keep them linked.
    for attempt in range(3):
        try:
            weather = get_weather(city)
            break
        except ConnectionError:
            time.sleep(0.5 * (attempt + 1))
    else:
        raise RuntimeError("weather service unavailable")

    hotels = search_hotels(city, max_price=150)
    choice = min(hotels, key=lambda h: h["price"])

    # Explicit tool call for anything that is not a decorated function, e.g. a model call.
    prompt = f"Weekend in {city}, forecast {weather['forecast']}, staying at {choice['name']}. Draft an itinerary."
    with run.tool("draft_itinerary", kind="llm", input=prompt) as call:
        call.set_output(call_llm(prompt))

    # A call that "succeeds" technically but fails for the business: mark it failed yourself.
    with run.tool("book_hotel", kind="http", target="POST https://booking.example/v1/bookings", input={"hotel": choice["name"]}) as call:
        response = book_hotel(choice["name"], happy)
        call.set_output(response)
        if response["status"] != "confirmed":
            call.fail(error_type="BookingDeclined", error_code=response["code"], message=response["detail"])
            raise BookingFailed(response["detail"])


def main() -> int:
    happy = "--happy" in sys.argv
    try:
        with solace.run("plan a weekend in Lisbon", model="example-model", tags={"env": "tutorial"}) as run:
            plan_trip(run, "Lisbon", happy)
        print("Trip booked.")
    except BookingFailed as e:
        print(f"Booking failed: {e}")  # the run is already recorded as failed

    # 4. Wait for delivery before exiting (the SDK also flushes at exit; this lets us print the result).
    result = solace.flush(timeout=15)
    stats = solace.stats()
    if not stats["enabled"]:
        print("Nothing was sent: the SDK is disabled because SOLACE_INGEST_KEY is not set.")
        return 1
    print(json.dumps({"flush": result, "sent": stats["sent"], "delivery_retries": stats["retries"], "dropped": stats["dropped_total"], "last_error": stats["last_error"]}, indent=2))
    if result["dropped"] or result["pending"]:
        print(f"Not everything reached Solace: {stats['disabled_message'] or stats['last_error']}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
