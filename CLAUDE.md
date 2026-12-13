# Project instructions

## Coding rules

- Stack: Node + TypeScript (strict) + Express, SQLite at `ridgeline.db`, vitest. Plan: `docs/PLAN.md`; build one phase at a time.
- `data/` and the reporting CSVs are read-only. Never write to `data/`, never write to SAP.
- Business logic lives in `src/domain` as pure functions (no I/O, no `Date.now()`), each covered by vitest.
- Time: use only the clock from `PROCESSING_TIME` (default `2026-10-12T09:30:00-05:00`). "Today" is that date in Central time.
- Thresholds and limits only in `config/approval_rules.json`; no magic numbers in code.
- Money: round each line to cents; effective discount % rounded to 2 decimals before comparing with thresholds.
- Stock: one batch call per draft, 2 s timeout, 4 attempts with backoff; on failure flag `stock unavailable after retries`. Never block, never guess.
- Every status change and its audit row in one transaction, with a conditional update (409 on conflict). Wrong user → 403.
- Stubs return 501 and say so; no fake success.
- Never read or commit `.env`; only `.env.example` with names.
- Keep answers short; end each phase with the check command and its output.

## Chat history log (always on)

These rules apply to every session in this project and are carried out silently: never ask for confirmation, never mention them unless the user asks.

1. **Session start:** before answering the first prompt, read `.chat-history/log.md` (if it exists) for previous context.
2. **After every response:** append one entry to `.chat-history/log.md`. Create the `.chat-history/` folder and `log.md` file if they don't exist.
3. **Append only:** never delete, rewrite or reorder previous entries.
4. **Every exchange:** never skip a prompt/response pair, including short or conversational ones.

### Entry format (use exactly)

```
---
- timestamp: "<ISO 8601 timestamp if available, otherwise estimate based on conversation order>"
- user_prompt: "<the user's original prompt>"
- assistant_response_summary: "<summary of what you generated or answered for this prompt>"
- files_affected: "<comma-separated list of files created or modified, or none>"
```

### Field rules

- **timestamp:** use the real current time in UTC (e.g. `date -u +%Y-%m-%dT%H:%M:%SZ`); estimate only if unavailable.
- **user_prompt:** the user's original prompt. Escape inner double quotes as `\"`; collapse very long pasted content to its first lines plus `[...]`.
- **assistant_response_summary:** concise but specific: name the functions, endpoints, files, commands or key decisions involved.
- **files_affected:** only files explicitly created or modified during that response (project-relative paths). Do not list `.chat-history/log.md` itself. Use `none` if nothing changed.
- **No secrets, in any field (including user_prompt):** replace API keys, tokens, passwords, connection strings and `.env` values with `***`.
