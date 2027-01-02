# Crew

Open `/crew` in a lead thread in OpenCode Desktop. The panel opens automatically for `crew-lead` unless you dismissed it for that session. Use `/crew` to reopen it. Existing `op-x` leads can open the same panel.

## Resume a project

A lead appears in **Projects** after its first matching dispatch or its first saved goal, instructions or pins. Opening the panel or renaming a chat leaves it unlisted. Two leads in the same directory have separate briefs, owners and handoffs.

In Desktop, choose **Preferences → Layout → Sidebar**. Select the lead's server and directory. The sidebar highlights assignments that need you or have work in progress. Select a title to return to its lead. A missing lead stays **Unavailable** in its last known directory. Expand **Archive** to find hidden projects and **Unarchive** to restore them. Archiving preserves work and requests. A new dispatch leaves archived projects hidden.

In `/crew`, select **Context** → **Edit brief** to change the goal, instructions or labeled paths and URLs. Each saved change advances the brief revision. Pins grant no access. The bundled lead sends the relevant pins with each assignment and reuses the same coordinator for revisions. Earlier reports stay visible as history until new steering replaces them. An older brief or steering message cannot close current work.

The **Threads** tab groups each assignment once. Its badge counts assignments waiting on you. Select a row in **Ready for review**, **Working** or **Done** to read its handoff inline. A blue dot marks a new or updated review. Reading clears the dot. Choose **Open session** for the full transcript.

Select **Mark done** to close a review yourself. Crew preserves the evidence and records the review as closed. Only the lead’s verification marks evidence as verified. Use **Reopen** to return a completed review to the queue. New steering starts another round of work.

| Group | Meaning |
| --- | --- |
| Waiting on you | The owner needs human input or a native form or permission awaits an answer. |
| Working | The owner or a descendant is running, or the owner reported ongoing work with a next action. |
| Ready for review | A current report awaits the lead's review. |
| Unknown | A read failed or an idle owner has no current report. **Requests unknown** means the count may be incomplete. |
| Done | The lead verified the evidence or the user explicitly closed or cancelled tracking. |

Known requests and activity take priority over review and completion. A successful run alone leaves the outcome open. `/crew-checkin` inspects all owned workers, including older assignments, and names where to respond.

| Workflow | Lead | Assignment owner | Check-in |
| --- | --- | --- | --- |
| Crew plugin | `crew-lead` | `crew-coordinator` | `/crew-checkin` |
| Existing dotfiles | `op-x` | `op-orchestrator` | `/op-checkin` |

Crew registers its own agents and command from the bundled [prompts](prompts/). It leaves the original definitions and existing sessions alone. By default, the Crew lead uses `google/gemini-4-neon`, and the coordinator follows `~/.agents/subagent-model-routing.md` (`openai/gpt-6.3-astra#medium` by default) and needs pstack for `poteto-mode`. When a default or saved model is not enabled in your OpenCode catalog, Crew omits the explicit model override so OpenCode falls back cleanly to your default model without failing startup or `/crew-checkin`. Both workflows use their own lead for check-in. Run the matching command in that lead thread.

## Respond to a request

The coordinator asks the lead directly. The lead answers within the brief or asks you in the lead conversation. Select a waiting assignment to open the session that owns its first pending form or permission. Expand the worker tree to choose a specific request. Respond in that session. A chat reply cannot grant a permission or override a denial. The panel tab counts native requests across the whole worker tree.

![Crew in an isolated Rune session with a running assignment, a pending question, and an expanded worker](docs/crew.png)

## Choose Crew models

Run `/setup-crew` in any session. If `opencode-pstack` is not configured, `/setup-crew` runs `opencode plugin add github:0xRichardH/opencode-pstack` automatically before prompting. If `opencode-pstack` is configured but failed to load, `/setup-crew` stops and reports the plugin error.

The command sends setup instructions to the current agent. The agent reads the enabled chat models and current choices via `crew_models`, proposes a Crew lead and coordinator, and asks you to confirm or change roles in chat using the native `question` tool. To narrow the offered models, add part of a provider or model name, for example `/setup-crew google`. Current and default choices remain available when enabled.

The lead must be an enabled chat model, with an optional variant (`provider/model#variant`). The coordinator can follow `~/.agents/subagent-model-routing.md` by choosing `Routing rule`, or use another enabled chat model. The agent saves the confirmed pair in OpenCode plugin storage across projects. New Crew leads and assignments use these defaults. Existing sessions keep their selected models. Running `/crew-checkin` switches that thread to the configured Crew lead and model when enabled. Setup leaves the original dotfile agents alone. Use `/setup-pstack` for worker models.

## Install locally

1. Use matching OpenCode server and Rune Desktop builds. This version targets `0.0.0-dev-1628` and the experimental GUI contract `1.23`.
2. In this checkout, run `npm ci --ignore-scripts` with Node 26. Keep the checkout and `node_modules` in place.
3. Append the absolute checkout path to the existing `plugins` array in `~/.config/opencode/opencode.json`. Keep other entries and their options. For example, add `"/home/richard/0xdev/code/opencode-crew"` as one array element.
4. In Desktop, enable **Crew** under **Settings > Extensions > Plugins** when prompted. Its `server-rpc` capability lets the panel read the board, edit the brief and archive or restore the project. Use a trusted OpenCode server.
5. Check that `opencode api get /api/plugin` lists `crew` as active. If the configuration has not refreshed, wait for a safe maintenance window. OpenCode's global reload cancels pending forms and permissions.
6. Select `crew-lead` or continue in `op-x`. Request a new assignment. On `crew-lead` threads, the Crew panel opens automatically; use `/crew` or **Toggle Crew** in the command palette to hide or reopen it.

## What appears

The server observes successful nested Code Mode calls to `opencode.session.create` that create an independent owner from its matching lead in the table above. It saves one pair of session IDs per dispatch in OpenCode's plugin storage. Crew saves the project brief and the latest handoff for each assignment. Follow-ups record the expected steering message before delivery. Keep secrets out of briefs, pins and handoffs.

The board reads the current thread's links, follows native `parentID` relationships, and checks pending forms and permissions. It never searches past conversations to guess ownership. Earlier assignments, missed hooks, and sessions created by other paths stay off the board. Reusing an existing owner keeps its original link. The link survives compaction and server restarts on the same installation. The dashboard cannot reconstruct it if storage is lost.

The panel shows every assignment with known activity, a request, incomplete reads or a current review. It also shows the eight most recent quiet assignments. Use **Show N older** and **Hide older** to change the view for one lead. `/crew-checkin` still checks every assignment.

`crew/board` returns `olderCount`. Pass `includeOlder: true` to get every root and `olderCount: 0`. The first read checks the worker trees. Later reads skip hidden idle trees until a session or request event changes them. Crew checks permissions through plugin instances in the worker’s directory. The panel and sidebar request complete boards, then check unknown permission counts in each worker’s own directory. Pending requests can disappear after a restart. Their absence grants no approval.

## Storage upgrades

Crew checks OpenCode plugin storage before registering its tools, commands, hooks and board. The integer `schemaVersion` belongs to storage. It is independent of the package version, board RPC and brief revisions.

On a fresh install or when the marker is absent or zero, Crew validates the saved model choices and dispatch links. Crew writes `schemaVersion = 1`, validates `project/<leadID>` and `handoff/<leadID>/<ownerID>` records, then advances to version 2. A version 1 store starts at the second step. Crew leaves existing keys and values in place, including steering IDs and delivery status. It sends no prompts and needs no model or network connection for this step. A current store skips migration.

If startup stops during adoption, retry once storage is available. If the plugin reports an invalid record or marker, preserve the store and repair or restore that entry before restarting. If the version is newer, use a Crew build that supports it. Never lower the version manually. Check the Crew entry in `opencode api get /api/plugin` for startup errors.

OpenCode shares storage across projects under the `crew` plugin ID. Crew serializes upgrades within one server and orders edits, steering and reports per lead. Run one Crew version against a store at a time. The host lacks cross-process compare-and-set, and older builds ignore the marker.

For a future format change, append a step to `upgrades` in `storage.ts`. Preserve a recoverable copy before transforming records. Validate the replacement before advancing the marker and test interruption at each write. Coordinate writers before introducing any step that cannot safely run twice.

## Verify

Dispatch and board rules in `blood/` compile to `wasm/crew.wasm`. `projects.ts` manages project state and `gui/row.ts` groups assignments for both Desktop views. Rebuilding or verifying WASM requires the `blood` compiler on `PATH`. Rebuild it with `npm run build:wasm`.

Run `npm run verify` with `opencode` and `blood` on `PATH` to run TypeScript typechecking (`npm run typecheck`), Blood checks (`blood check`, `blood lint`, `blood test`), WASM byte-parity verification (`npm run verify:wasm`), and the full system test suite (`npm test`). The system test uses a disposable home, two temporary projects, a loopback model fixture, and a private OpenCode server. It restarts only that test server.

## Uninstall

Finish pending Crew work before removing its agents. Disable **Crew** in Desktop. Remove just the Crew entry from `plugins`. Confirm that `crew` disappears from the plugin list after configuration refresh. This leaves your sessions and other plugins intact. Disabling the plugin does not erase saved briefs, pins, assignment links, handoffs or model choices.
