Configure the Crew lead and coordinator models. Work through chat with the native `question` tool. Do not use a model-picker form.

Filter: {{filter}}
Pstack: {{pstack}}

1. Read live state. In `execute`, run `return await tools.crew_models({})`. It returns `current`, `defaults`, and `models` (each enabled chat model with its allowed `variants`). Only use a `model` or `model#variant` from `models`. Never invent a model ID or variant.
   If `Pstack` says `opencode-pstack` was added just now, note that for the user (and remind them to enable/reload if prompted and use `/setup-pstack` for worker models).
   When Filter is not `(none)`, offer only models whose `model` contains it case-insensitively, plus the current and default choices when they are enabled chat models. If no available model matches the filter, tell the user there are no matching chat models and stop.
2. Apply Crew's rules. The lead must be an enabled chat model, either `provider/model` (default variant) or `provider/model#variant` for a listed variant. The coordinator is either `Routing rule` (the default, following `~/.agents/subagent-model-routing.md` with no explicit model) or an enabled chat model reference. Current and default choices remain available when enabled.
3. Confirm with the user before saving. Use the `question` tool to show the proposed lead and coordinator and ask whether to accept them or change a role. Offer the detected matching models and variants, plus `Routing rule` for the coordinator, and include current and default choices when enabled. When many models or variants match, keep the picker compact by offering the top candidates (plus current and default choices) or asking the user to re-run `/setup-crew <filter>` to narrow the list. If the user cancels or dismisses, stop without saving.
4. Save with `crew_models`, passing the current choices read in step 1 as `expected`:
   `return await tools.crew_models({ lead, coordinator, expected: current })`
   If it returns an error, report it. On "Models or settings changed. Run /setup-crew again.", read `crew_models({})` again and ask the user to confirm fresh choices.
5. On saved, tell the user the saved lead and coordinator. Choices apply to new Crew leads and assignments across projects. Existing sessions keep their models; `/crew-checkin` switches the thread to the configured lead when enabled. Re-running `/setup-crew` updates the choices. Setup leaves the original dotfile agents alone. Use `/setup-pstack` for worker models.
