# Crew

Open `/crew` in a lead thread in OpenCode Desktop. For routed `crew-lead` threads, the **Crew** panel opens automatically unless you closed it for that session (running `/crew` clears dismissal when reopening). The panel lists assignments that thread dispatched while the plugin was active, sorted by pending requests, active work, and most recent update. The panel tab title shows the total pending count when requests await review. Use the arrows to expand or collapse workers (collapsed rows still surface blocked worker counts). Click a row to open its session and inspect work or pending requests. The refresh button reads the latest state.

Use the check-in command for the current workflow to review decisions, evidence, and task completion.

| Workflow | Lead | Assignment owner | Check-in |
| --- | --- | --- | --- |
| Crew plugin | `crew-lead` | `crew-coordinator` | `/crew-checkin` |
| Existing dotfiles | `op-x` | `op-orchestrator` | `/op-checkin` |

Crew registers its own agents and command from the bundled [prompts](prompts/). It leaves the original definitions and existing sessions alone. By default, the Crew lead uses `google/gemini-4-neon`, and the coordinator follows `~/.agents/subagent-model-routing.md` (`openai/gpt-6.3-astra#medium` by default) and needs pstack for `poteto-mode`. When a default or saved model is not enabled in your OpenCode catalog, Crew omits the explicit model override so OpenCode falls back cleanly to your default model without failing startup or `/crew-checkin`. Both workflows use their own lead for check-in. Run the matching command in that lead thread.

Crew shows session activity and the outcome of the last run. A successful run can leave work unfinished. A count covers native requests only. Questions in chat still belong to the conversation.

![Crew in an isolated Rune session with a running assignment, a pending question, and an expanded worker](docs/crew.png)

## Choose Crew models

Run `/setup-crew` in any session. If `opencode-pstack` is not configured, `/setup-crew` runs `opencode plugin add github:0xRichardH/opencode-pstack` automatically before prompting. If `opencode-pstack` is configured but failed to load, `/setup-crew` stops and reports the plugin error.

The command sends setup instructions to the current agent. The agent reads the enabled chat models and current choices via `crew_models`, proposes a Crew lead and coordinator, and asks you to confirm or change roles in chat using the native `question` tool. To narrow the offered models, add part of a provider or model name, for example `/setup-crew google`. Current and default choices remain available when enabled.

The lead must be an enabled chat model, with an optional variant (`provider/model#variant`). The coordinator can follow `~/.agents/subagent-model-routing.md` by choosing `Routing rule`, or use another enabled chat model. The agent saves the confirmed pair in OpenCode plugin storage across projects. New Crew leads and assignments use these defaults. Existing sessions keep their selected models. Running `/crew-checkin` switches that thread to the configured Crew lead and model when enabled. Setup leaves the original dotfile agents alone. Use `/setup-pstack` for worker models.

## Install locally

1. Use matching OpenCode server and Rune Desktop builds. This proof targets `0.0.0-dev-1608` and the experimental GUI contract `1.22`.
2. In this checkout, run `npm ci --ignore-scripts` with Node 26. Keep the checkout and `node_modules` in place.
3. Append the absolute checkout path to the existing `plugins` array in `~/.config/opencode/opencode.json`. Keep other entries and their options. For example, add `"/home/richard/0xdev/code/opencode-crew"` as one array element.
4. In Desktop, enable **Crew** under **Settings > Extensions > Plugins** when prompted. Its `server-rpc` capability lets the panel call the read-only board method. Crew never submits answers or permission decisions.
5. Check that `opencode api get /api/plugin` lists `crew` as active. If the configuration has not refreshed, wait for a safe maintenance window. OpenCode's global reload cancels pending forms and permissions.
6. Select `crew-lead` or continue in `op-x`. Request a new assignment. On `crew-lead` threads, the Crew panel opens automatically; use `/crew` or **Toggle Crew** in the command palette to hide or reopen it.

## What appears

The server observes successful nested Code Mode calls to `opencode.session.create` that create an independent owner from its matching lead in the table above. It saves one pair of session IDs per dispatch in OpenCode's plugin storage. No titles, messages, approvals, or status snapshots are stored there.

The board reads the current thread's links, follows native `parentID` relationships, and checks pending forms and permissions. It never searches past conversations to guess ownership. Earlier assignments, missed hooks, and sessions created by other paths stay off the board. Reusing an existing owner keeps its original link. The link survives compaction and server restarts on the same installation. The dashboard cannot reconstruct it if storage is lost.

The panel always shows assignments with a running session, pending form or permission request anywhere in the worker tree. It also shows the eight most recently updated inactive assignment roots. Use **Show N older** and **Hide older** to change the view for one lead. `/crew-checkin` still checks every assignment.

`crew/board` returns `olderCount`. Pass `includeOlder: true` to get every root and `olderCount: 0`. The first read checks the worker trees. Later reads skip hidden idle trees until a session or request event changes them. Crew checks permissions through plugin instances in the worker’s directory. Rune checks visible sessions with unknown counts through their permission endpoints. Pending requests can disappear after a restart. Their absence grants no approval.

## Verify

Crew's pure server logic lives in `blood/` and compiles to `wasm/crew.wasm`. Rebuilding or verifying WASM requires the `blood` compiler on `PATH`. Rebuild it with `npm run build:wasm`.

Run `npm run verify` with `opencode` and `blood` on `PATH` to run TypeScript typechecking (`npm run typecheck`), Blood checks (`blood check`, `blood lint`, `blood test`), WASM byte-parity verification (`npm run verify:wasm`), and the full system test suite (`npm test`). The system test uses a disposable home, two temporary projects, a loopback model fixture, and a private OpenCode server. It restarts only that test server.

## Uninstall

Finish pending Crew work before removing its agents. Disable **Crew** in Desktop. Remove just the Crew entry from `plugins`. Confirm that `crew` disappears from the plugin list after configuration refresh. This leaves your sessions and other plugins intact. Disabling the plugin does not erase stored ID pairs or model choices.
