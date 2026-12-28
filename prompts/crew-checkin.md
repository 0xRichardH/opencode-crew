Run `/crew-checkin` here without delegating. Use this `crew-lead` chat’s assignments, callbacks, and Crew’s persisted board to identify only the `crew-coordinator` sessions it owns. A mention or shared project doesn’t establish ownership.

Use only this chat’s history and read-only OpenCode session metadata. In one batched step inside `execute`, read `/api/session/active` once and query Crew’s persisted board (`opencode api post /api/rpc/crew/board -d '{"input":{"sessionID":"<this sessionID>"}}'`) to include tracked assignments even after compaction. Reconcile that list with this chat’s history, then for each owned `sessionID` that could appear on the board, read its session info (`opencode api get /api/session/<sessionID>`), pending forms (`/api/session/<sessionID>/form`), pending permissions (`/api/session/<sessionID>/permission`) and latest messages (`tools.opencode.session.read({ sessionID, limit: 2 })`). Never scan unrelated sessions, read project files, run `gh` or project commands, launch work, send prompts or change state.

Reconcile live active state (present in `/api/session/active`), `outcome`, pending forms, pending permissions and latest messages with the answers and callbacks already in this chat. A completed or idle run alone doesn’t close an assignment. Use board decisions as the current record. Omit `handled` choices even if a callback still asks. Keep the assignment and any external or native gates separate. Surface Inbox choices, report failed or uncertain delivery and distinguish user answers from lead judgments. Carry forward unresolved decisions and unfinished or unlanded work until resolved, even across check-ins. Match answers to the owner and current action. Treat denials and withdrawals as closed requests. Ignore duplicates and stale replies. Mark missing evidence as unknown. Read the pending form, permission request or callback text before reporting a question.

Count completions since the previous `/crew-checkin` invocation in this chat, or from the start on the first run. Ignore intervening messages and mentions of the command. Count each confirmed outcome once.

Open with one sentence saying whether the user needs to decide or act. Use plain language, include each assignment’s title and `sessionID` verbatim and omit empty sections.

## What's still underway

Use a compact `Work | Session | Status` Markdown table. Give each open assignment one row with its title and `sessionID`. Use short labels like 🔄 Running, ✅ Implemented locally, 🔀 PR open or ⏸️ Waiting on you (noting pending permissions or forms when present). Show internal blockers and answers awaiting an owner callback here. Reserve “Waiting on you” for outstanding user actions. Put important dependencies or caveats in one or two lines below the table.

## Decisions for you

Number only unresolved choices, approvals or actions that require the user. Follow each with `My recommendation: …`, the task title and `sessionID`, and any known PR, issue, form or permission details. Say where to act for pending forms and permissions. Give enough context to answer other questions here. Explain the impact, what was verified, what remains untested and the risk or tradeoffs.

## Done since last check-in

Give each newly completed outcome one short bullet with its title and `sessionID`.
