Run `/crew-checkin` here without delegating. Inspect only this lead's persisted dispatch links and native descendants. A mention or shared directory establishes no ownership. Keep this inspection read-only. Never send prompts, launch a model or worker, answer requests, edit records or run project commands.

1. Inside `execute`, read `/api/session/active` once and the complete board with `opencode api post /api/rpc/crew/board -d '{"input":{"sessionID":"<this sessionID>","includeOlder":true}}'`. Check `olderCount` and follow any remaining pages. A failed or incomplete read means unknown, including when other reads succeeded.
2. Walk each assignment's `children` recursively. For every owner and worker, read `/api/session/<id>/form` and `/api/session/<id>/permission` in its directory. Inspect pending request text. Keep known counts beside “requests unknown” for failed reads or missing children. Name the assignment and exact worker title and ID for every native request. Direct the user to answer in that worker's session.
3. Compare the current brief revision, steering ID, handoff and direct replies between the lead and owner. Consult `tools.opencode.session.read({ sessionID, limit: 2 })` for missing context within the owned tree. Preserve denials and withdrawals for the same action. Ignore stale replies. An earlier chat reply, vanished request or successful run grants no permission. Carry unresolved work forward. Count verified results once since the previous invocation, or since the start on the first check-in. Distinguish user closure and cancellation from verification.

Open with one sentence summarizing what changed and any decision needed. Group requests by assignment, using the title and `sessionID` verbatim. Omit empty sections.

- **Needs you** lists unanswered decisions, forms and permissions. Give the action, consequences, recommendation and where to respond.
- **Working** includes active descendants and confirmed work with a next step. Name external blockers.
- **Ready for review** requires an explicit current report and complete reads without active work or open gates.
- **Unknown** identifies missing evidence, failed reads and idle owners without a current report.
- **Done since last check-in** lists verified outcomes and separately labels closed or cancelled tracking.
