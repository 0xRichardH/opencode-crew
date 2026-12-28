# Crew

Open `/crew` in a lead thread in OpenCode Desktop. For routed `crew-lead` threads, the **Crew** panel opens automatically unless you closed it for that session (running `/crew` clears dismissal when reopening). The panel lists assignments that thread dispatched while the plugin was active, sorted by pending requests, active work, and most recent update. The panel tab title shows the total pending count when requests await review. Use the arrows to expand or collapse workers (collapsed rows still surface blocked worker counts). Click a row to open its session and inspect work or pending requests. The refresh button reads the latest state.

Use the check-in command for the current workflow to review decisions, evidence, and task completion.

| Workflow | Lead | Assignment owner | Check-in |
| --- | --- | --- | --- |
| Crew plugin | `crew-lead` | `crew-coordinator` | `/crew-checkin` |
| Existing dotfiles | `op-x` | `op-orchestrator` | `/op-checkin` |

Crew registers its own agents and command from the bundled [prompts](prompts/). It leaves the original definitions and existing sessions alone. By default, the Crew lead uses `google/gemini-4-neon`, and the coordinator follows `~/.agents/subagent-model-routing.md` (`openai/gpt-6.3-astra#medium` by default) and needs pstack for `poteto-mode`. When a default or saved model is not enabled in your OpenCode catalog, Crew omits the explicit model override so OpenCode falls back cleanly to your default model without failing startup or `/crew-checkin`. Both workflows use their own lead for check-in. Run the matching command in that lead thread.

## Answer a Crew decision

In a `crew-lead` thread, open `/crew`. **Inbox** shows single-choice questions the lead opens for an assignment or escalates after coordinator review. Choose an option, check the assignment and answer, then click **Confirm answer**. Cancel leaves the question open. A choice the lead can settle within the brief goes straight to the coordinator and stays out of Inbox.

If you already answered elsewhere, click **Mark as done** on that question and confirm. You can leave every option unselected. Crew removes only that request from Inbox and future check-ins. It records a manual acknowledgement and sends nothing. The assignment stays open. Required forms, permissions and verification of external work still apply.

Expand **Decision delivery** to see the lead's basis, selected answer and delivery status. **Delivered** means the host accepted the matching prompt for the destination session. It says nothing about whether the agent read it or completed the work. If delivery fails, restore the linked session and its original role, then choose **Retry delivery** and confirm. For an unconfirmed or uncertain send, check the destination first. Retry reuses the stored message ID and text. A cancelled or removed host message could be sent again. Crew never retries in the background.

**Work** shows native execution and pending requests. Open the owning session to answer a form or permission request. A panel choice cannot grant native permission. The panel count includes open choices and pending native requests. `/crew-checkin` reads the same decision records without changing them.

You can also reply in the lead chat with a unique option label, such as `Markdown` or `I choose Markdown.` When the lead submits that answer, Crew checks the current user message against the choices open when it arrived and again at submission. Ambiguous replies, forwarded messages and stale revisions leave the card open. Use the panel if the text does not match. The host treats ordinary API prompts like typed user messages. Keep server access private.

![Confirm a single choice in Crew Inbox alongside Work](docs/inbox.png)

### Agent contract

The coordinator uses Code Mode instead of a separate callback for the same question. Use a stable issue ID of 1 to 64 letters, digits, underscores or hyphens per assignment. Give two to six distinct choices of up to 160 bytes each. Include consequences and a recommendation in the question. For example, with the originating lead ID in `originSessionID`, call the following tool.

```ts
return await tools.crew_report({
  action: 'ask', sessionID: originSessionID, id: 'format',
  question: 'Which format should I export? I recommend CSV for spreadsheets. JSON preserves nested fields.',
  choices: ['CSV', 'JSON'],
})
```

The lead receives `ownerID`, `id` and `revision` in the review prompt. Pass them back to `tools.crew_report` with `action: 'resolve'`, a zero-based `choice` and a `basis`. If the user needs to decide, use `action: 'escalate'` and a `basis` without `choice`. Reusing an ID with different content fails. Repeating a manually handled request returns `handled` without an answer, approval or delivery. Use a fresh ID when changed circumstances genuinely require a new decision. Refresh Crew if a submission is stale.

For a new user decision, the lead calls `ask` with the coordinator’s `ownerID` in place of `sessionID`. For an explicit reply in lead chat, use `answer` with that owner, issue ID, returned revision and zero-based choice. Check `ok` and `delivery`. Crew stores the user message ID and sends the answer to the owner. Never send a parallel callback for that answer.

![Crew in an isolated Rune session with a running assignment, a pending question, and an expanded worker](docs/crew.png)

## Choose Crew models

Run `/setup-crew` in any session. If `opencode-pstack` is not configured, `/setup-crew` runs `opencode plugin add github:0xRichardH/opencode-pstack` automatically before prompting. If `opencode-pstack` is configured but failed to load, `/setup-crew` stops and reports the plugin error.

The command sends setup instructions to the current agent. The agent reads the enabled chat models and current choices via `crew_models`, proposes a Crew lead and coordinator, and asks you to confirm or change roles in chat using the native `question` tool. To narrow the offered models, add part of a provider or model name, for example `/setup-crew google`. Current and default choices remain available when enabled.

The lead must be an enabled chat model, with an optional variant (`provider/model#variant`). The coordinator can follow `~/.agents/subagent-model-routing.md` by choosing `Routing rule`, or use another enabled chat model. The agent saves the confirmed pair in OpenCode plugin storage across projects. New Crew leads and assignments use these defaults. Existing sessions keep their selected models. Running `/crew-checkin` switches that thread to the configured Crew lead and model when enabled. Setup leaves the original dotfile agents alone. Use `/setup-pstack` for worker models.

## Install locally

1. Use matching OpenCode server and Rune Desktop builds. This proof targets `0.0.0-dev-1608` and the experimental GUI contract `1.22`.
2. In this checkout, run `npm ci --ignore-scripts` with Node 26. Keep the checkout and `node_modules` in place.
3. Append the absolute checkout path to the existing `plugins` array in `~/.config/opencode/opencode.json`. Keep other entries and their options. For example, add `"/home/richard/0xdev/code/opencode-crew"` as one array element.
4. In Desktop, enable **Crew** under **Settings > Extensions > Plugins** when prompted. Its `server-rpc` capability lets the panel read the board, confirm Crew choices and retry deliveries. Use a trusted OpenCode server. RPC handlers validate the assignment and revision but receive no separate human identity. Treat answers as guidance within the brief.
5. Check that `opencode api get /api/plugin` lists `crew` as active. If the configuration has not refreshed, wait for a safe maintenance window. OpenCode's global reload cancels pending forms and permissions.
6. Select `crew-lead` or continue in `op-x`. Request a new assignment. On `crew-lead` threads, the Crew panel opens automatically; use `/crew` or **Toggle Crew** in the command palette to hide or reopen it.

## What appears

The server observes successful nested Code Mode calls to `opencode.session.create` that create an independent owner from its matching lead in the table above. It saves one pair of session IDs per dispatch in OpenCode's plugin storage. Crew also stores each structured decision, source references, review basis, chosen answer, and current outgoing prompt and status. These records survive restart and compaction. Keep secrets out of questions and choices. The plugin rejects concurrent writes to the same decision within one server instance. Storage offers no cross-process compare-and-set.

The board reads the current thread's links, follows native `parentID` relationships, and checks pending forms and permissions. It never searches past conversations to guess ownership. Earlier assignments, missed hooks, and sessions created by other paths stay off the board. Reusing an existing owner keeps its original link. The link survives compaction and server restarts on the same installation. The dashboard cannot reconstruct it if storage is lost.

The board RPC leaves permission counts unknown. Rune reads them from each linked session’s permission endpoint because a folder can contain multiple workspaces. Missing responses stay unknown. Pending requests reflect the live server and can disappear after a restart. Their absence grants no approval.

## Storage upgrades

Crew checks OpenCode plugin storage before registering its tools, commands, hooks and board. The integer `schemaVersion` belongs to storage. It is independent of the package version, board RPC and decision revisions.

On a fresh install or when the marker is absent or zero, Crew validates the saved model choices, dispatch links and any Inbox records. The only write is `schemaVersion = 1`. Crew leaves existing keys and values in place, including pending prompts, delivery failures and message IDs. It sends no prompts and needs no model or network connection for this step. A current store skips migration. Manual handling keeps the original question and source under the same key. The terminal `handled` record has a user actor and timestamp with no selected option, outgoing prompt or delivery status. Earlier clients may show these records as unknown deliveries.

If startup stops during adoption, retry once storage is available. If the plugin reports an invalid record or marker, preserve the store and repair or restore that entry before restarting. If the version is newer, use a Crew build that supports it. Never lower the version manually. Check the Crew entry in `opencode api get /api/plugin` for startup errors.

OpenCode shares storage across projects under the `crew` plugin ID. Simultaneous version 1 startups validate without changing records and can safely write the same marker. Run one Crew version against a store at a time. The host lacks cross-process compare-and-set, and older builds ignore the marker.

For a future format change, append a step to `upgrades` in `storage.ts`. Preserve a recoverable copy before transforming records. Validate the replacement before advancing the marker and test interruption at each write. Coordinate writers before introducing any step that cannot safely run twice.

## Verify

Crew's pure server logic lives in `blood/` and compiles to `wasm/crew.wasm`. Rebuilding or verifying WASM requires the `blood` compiler on `PATH`. Rebuild it with `npm run build:wasm`.

Run `npm run verify` with `opencode` and `blood` on `PATH` to run TypeScript typechecking (`npm run typecheck`), Blood checks (`blood check`, `blood lint`, `blood test`), WASM byte-parity verification (`npm run verify:wasm`), and the full system test suite (`npm test`). The system test uses a disposable home, two temporary projects, a loopback model fixture, and a private OpenCode server. It restarts only that test server.

## Uninstall

Finish pending Crew work before removing its agents. Disable **Crew** in Desktop. Remove just the Crew entry from `plugins`. Confirm that `crew` disappears from the plugin list after configuration refresh. This leaves your sessions and other plugins intact. Disabling the plugin does not erase stored ID pairs, decisions or model choices.
