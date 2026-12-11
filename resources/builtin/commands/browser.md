---
name: browser
description: Verify a UI flow in the browser and report it with evidence
---

Verify the flow below in a real browser and report evidence, not impressions.

1. State the flow and its pass condition in one or two lines, plus the URL or the command that serves it. Read `AGENTS.md` for the dev command and URL instead of guessing.

2. Use a server that is already running. If the URL does not answer, ask the user to start the server and wait; do not try to daemonize it with bash. Do not stop a server you did not start.

3. Drive the browser tool, not the code: open the URL, snapshot the page, act through the real controls, and wait for the result of each action. When a step needs a login, 2FA, a captcha or a payment, stop and ask the user to do it.

4. Check the evidence a screenshot cannot show: use the browser tool's `console` and `network` actions for errors and failed requests, and read the response behind the visible state. Reproduce the primary path and at least one boundary or failure case the change touches. Check one narrow viewport as well as the desktop width.

5. Capture screenshots at the states that prove the result. If the flow fails, report the failing step with its console and network evidence. Fix it only when the user asked for a fix, then rerun the same flow.

6. Report the URL, the steps, what passed, what failed, and the screenshot or log that shows it. Close the tabs you opened.

Flow: ${ARGUMENTS:-verify the UI change in this conversation}
