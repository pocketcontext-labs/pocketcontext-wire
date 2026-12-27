# PocketContext Wire

Personal, single-owner **Telegram Web** passive memory archive and remote MCP server in one Go binary (`pocketcontext-wire`), designed to run locally or on **PocketContext Drop**.

- **100% passive Chrome MV3 extension** (`extension/`): observes Telegram Web (`web.telegram.org/k/` and `web.telegram.org/a/`) as you read normally — zero clicks, zero auto-scrolling, zero DOM mutations, zero extra network requests.
- **Telegram Desktop JSON backfill**: upload official `result.json` exports idempotently.
- **Full-text FTS5 search & remote MCP (OAuth 2.1)**: `wire_search`, `wire_query`, `wire_read`, `wire_schema`, and `wire_write`.
- **Single-owner privacy & security**: write-only revocable `wire_ing_*` ingest tokens (SHA-256 hashed, never readable via SQL/MCP/backups), PocketContext Stock Apps light & dark UI.

## Development

```bash
make ui
make ext
make test
make build
```
