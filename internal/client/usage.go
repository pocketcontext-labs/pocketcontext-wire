package client

const Usage = `pocketcontext-wire — personal passive Telegram Web archive & remote MCP in one binary

Project and server:
  init [--port N] [--password-stdin] create a project, database and reader account
  open [--no-browser] [--public]     open the Wire reader, already signed in
  start | ensure-running [--take-over]
  stop | status | flush | recover --keep local|synced
  backup --out FILE                  write a portable drop-backup/v1 ZIP archive
  restore FILE [--owner-email EMAIL] restore from a portable backup ZIP archive
  password [--password-stdin]        change the reader password
  serve [--domain HOST [--mcp]]      run the server (loopback, HTTPS, or hosted)

Wire (reads use custom ops, SQL, and FTS5 search; every request needs a sign-in):
  schema                             list SQL-readable tables, columns and search indexes
  sql | query SQL                    run one read-only SQL SELECT
  read OP [JSON]                     call a Wire read operation
  write OP [JSON]                    call a Wire write operation
  search TERMS [--index messages|chats|contacts]
                                     full-text search across captured Telegram data

Remote access:
  login-code [--ttl SECONDS]         issue a one-time sign-in code for another computer
  login --url URL [--code-stdin]     sign in to a remote server
  logout --url URL                   remove the stored remote session token
  tunnel serve | forward             private tailcat tunnel

Run 'pocketcontext-wire help COMMAND' for details on any command.
`
