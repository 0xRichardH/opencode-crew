# Crew

Open `/crew` in a main `op-x` thread in OpenCode Desktop. The **Crew** panel lists assignments that thread dispatched while the plugin was active. Use the arrows to expand workers. Open a session to review its requests or inspect its work. The refresh button reads the latest state.

Crew leaves `op-x`, `op-orchestrator`, `/op-checkin`, and pstack unchanged. Use `/op-checkin` for decisions, evidence, and task completion. Crew shows session activity and the outcome of the last run. A successful run can leave work unfinished. A count covers native requests only. Questions in chat still belong to the conversation.

![Crew in an isolated Rune session with a running assignment, a pending question, and an expanded worker](docs/crew.png)

## Install locally

1. Use matching OpenCode server and Rune Desktop builds. This proof targets `0.0.0-dev-1608` and the experimental GUI contract `1.22`.
2. In this checkout, run `npm ci --ignore-scripts` with Node 26. Keep the checkout and `node_modules` in place.
3. Append the absolute checkout path to the existing `plugins` array in `~/.config/opencode/opencode.json`. Keep other entries and their options. For example, add `"/home/richard/0xdev/code/opencode-crew"` as one array element.
4. In Desktop, enable **Crew** under **Settings > Extensions > Plugins** when prompted. Its `server-rpc` capability lets the panel call the read-only board method. Crew never submits answers or permission decisions.
5. Check that `opencode api get /api/plugin` lists `crew` as active. If the configuration has not refreshed, wait for a safe maintenance window. OpenCode's global reload cancels pending forms and permissions.
6. Start a new assignment from `op-x`. Open `/crew` in that same thread, or choose **Toggle Crew** in the command palette.

## What appears

The server observes successful nested Code Mode calls to `opencode.session.create` from `op-x` that create independent `op-orchestrator` sessions. It saves one pair of session IDs per dispatch in OpenCode's plugin storage. No titles, messages, approvals, or status snapshots are stored there.

The board reads the current thread's links, follows native `parentID` relationships, and checks pending forms and permissions. It never searches past conversations to guess ownership. Earlier assignments, missed hooks, and sessions created by other paths stay off the board. Reusing an existing owner keeps its original link. The link survives compaction and server restarts on the same installation. The dashboard cannot reconstruct it if storage is lost.

The board RPC leaves permission counts unknown. Rune reads them from each linked session’s permission endpoint because a folder can contain multiple workspaces. Missing responses stay unknown. Pending requests reflect the live server and can disappear after a restart. Their absence grants no approval.

## Verify

Run `npm run typecheck` and `npm test` with `opencode` on `PATH`. The test uses a disposable home, two temporary projects, a loopback model fixture, and a private OpenCode server. It restarts only that test server.

## Uninstall

Disable **Crew** in Desktop. Remove just the Crew entry from `plugins`. Confirm that `crew` disappears from the plugin list after configuration refresh. This leaves your sessions and other plugins intact. Disabling the plugin does not erase stored ID pairs.
