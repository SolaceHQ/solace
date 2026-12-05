# Python SDK video: production notes (internal)

Internal notes for recording and publishing the Python SDK tutorial video. The public script, which
viewers can follow along with, is [docs/tutorials/python-sdk-video.md](../tutorials/python-sdk-video.md).

This file holds no secrets. The repository is public, so this file is readable by anyone. Move it to
private storage if the team prefers to keep production notes out of the repository.

## Title, thumbnail and duration

- **Title:** "Debug your AI agent's failed runs: Solace Python SDK in 7 minutes"
- **Alternatives:**
  - "Connect any Python agent to Solace (SDK beta walkthrough)"
  - "Why did my agent fail? Tracing tool calls, errors and retries with Solace"
- **Thumbnail text:** large, "WHY DID MY AGENT FAIL?"; small, "Python SDK · 7 min". Visual: the
  investigation's red `book_hotel Failed` row next to the green "Retry of #0" badge.
- **Required:** the badge "Experimental · beta", on the thumbnail or in the first 5 seconds. (Until 2026-12-05 this read "invite-only beta"; recordings made before then say so.)

| Section | Target | Script estimate |
| --- | --- | --- |
| 1. Introduction | 30–45 s | 0:40 |
| 2. Setup | 1 min | 1:15 |
| 3. Integration | 2 min | 2:05 |
| 4. Execution | 1 min | 0:55 |
| 5. Investigation | 1–2 min | 1:45 |
| Outro | n/a | 0:15 |
| **Total** | | **about 6:55** (6:40–7:25 depending on pace) |

The estimate assumes about 150 spoken words per minute plus the pauses noted in the script.

## Before recording

1. **Gate: approvals.** Record only once the release tag exists and the deployment that viewers will
   use is decided (see [docs/proposals/](../proposals/)). The setup section must show the real
   endpoint and admission flow that viewers will get.
2. **Deployment.** Record against a deployment where SDK ingestion is enabled
   (`SOLACE_INGEST_ENABLED=1`) and the recording workspace is admitted. **Do not enable Production
   ingestion for the video without the owner's approval.** If the deployment is a Preview behind
   Vercel's login, record in a browser signed in to Vercel. Turning on a protection bypass is a
   settings change and needs approval.
3. **Workspace.** Use a fresh browser profile, so the recording starts in a new, empty workspace.
   Blur or crop the workspace ID and the deployment URL if they should not be public.
4. **Terminal.** Large font (18 pt or more), light theme, clean prompt, in an empty folder. The
   download in section 2 is filmed, so the folder starts empty.
5. **Editor.** `agent.py` with line numbers on and folding off.
6. **Key.** Create the key on camera in section 2 and **revoke it right after recording**. Blur the
   key in editing.
7. **Dry run.** Run the whole script once. Then delete the workspace (Settings → Delete this
   workspace) and start again in a fresh profile, so the Runs list is empty for the take.

## What the video must not imply

- **The package is not on PyPI.** Never show `pip install solace-sdk` on its own.
- **Ingestion on the public site:** until it is enabled, never imply www.solace.fast accepts events
  (it returns `404 INGEST_DISABLED`).
- **Keys require admission to the beta.**
- **There are no framework integrations.** The SDK is called by hand.
- **The example's services are simulated:** no real weather, hotel, model or payment API is called.
  "example-model" is a placeholder model name.
- **The flush interval:** do not say events are sent every second. Batches go out at most every 10
  seconds; `flush()` sends at once.

## Before publishing

- Check that the tag (`sdk-v0.1.0rc2`), the version (`0.1.0rc2`), the outputs on screen and the
  availability statements are still true. `src/lib/ingest/sdkRelease.ts` is the single source for the
  tag and the install command.
- Run `npm run check`: `e2e/tutorial.spec.ts` runs the tutorial's agent against a local Solace build
  and checks the investigation shown in the video.
- If the SDK reaches PyPI or the public site enables ingestion, re-record section 2.
