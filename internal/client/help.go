package client

import (
	"fmt"
	"os"
	"strings"
)

type helpEntry struct {
	usage   string
	summary string
	example string
}

var commandHelp = map[string]helpEntry{
	"init":           {"init [--port N] [--password-stdin]", "Create a Wire project, database and account.", "pocketcontext-wire init"},
	"open":           {"open [--no-browser] [--public]", "Open the Wire reader, signed in.", "pocketcontext-wire open"},
	"serve":          {"serve [--domain HOST [--mcp]]", "Serve Wire locally or on a public HTTPS origin.", "pocketcontext-wire serve --domain wire.example.com --headless --mcp"},
	"start":          {"start [--take-over]", "Start the local Wire background server.", "pocketcontext-wire start"},
	"ensure-running": {"ensure-running [--take-over]", "Ensure the local Wire background server is running.", "pocketcontext-wire ensure-running"},
	"stop":           {"stop", "Stop the local Wire server and flush changes.", "pocketcontext-wire stop"},
	"status":         {"status", "Show Wire project and server status.", "pocketcontext-wire status"},
	"flush":          {"flush", "Flush the working database back to the synced snapshot.", "pocketcontext-wire flush"},
	"recover":        {"recover --keep local|synced", "Resolve a synced database conflict.", "pocketcontext-wire recover --keep local"},
	"backup":         {"backup --out FILE", "Create a sanitized portable backup ZIP.", "pocketcontext-wire backup --out wire-backup.zip"},
	"restore":        {"restore FILE [--owner-email EMAIL]", "Restore a sanitized portable backup ZIP.", "pocketcontext-wire restore wire-backup.zip"},
	"password":       {"password [--password-stdin]", "Change the reader password.", "pocketcontext-wire password"},
	"skill":          {"skill [--agent NAME] [--dir PATH]", "Install the Wire agent skill.", "pocketcontext-wire skill"},
	"whoami":         {"whoami", "Show the signed-in account.", "pocketcontext-wire whoami"},
	"schema":         {"schema", "List SQL-readable tables, columns, and search indexes.", "pocketcontext-wire schema"},
	"sql":            {"sql QUERY", "Run a read-only SQL SELECT.", "pocketcontext-wire sql \"SELECT title, message_count FROM chats ORDER BY last_message_at DESC LIMIT 20\""},
	"query":          {"query QUERY", "Alias for sql.", "pocketcontext-wire query \"SELECT sender_name, body FROM messages ORDER BY sent_at DESC LIMIT 10\""},
	"read":           {"read OP [JSON]", "Call a Wire read operation (workspace.info, stats.overview, chat.list, chat.get, contact.list, contact.get, message.list, token.list).", "pocketcontext-wire read stats.overview"},
	"write":          {"write OP [JSON]", "Call a Wire write operation (ingest.batch, import.json, chat.note, contact.note, token.create, token.revoke).", "pocketcontext-wire write token.create '{\"label\":\"Chrome\"}'"},
	"search":         {"search TERMS [--index messages|chats|contacts] [--limit N]", "Full-text FTS5 search over captured Telegram data.", "pocketcontext-wire search \"firecracker\" --index messages --limit 10"},
	"login-code":     {"login-code [--ttl SECONDS]", "Issue a one-time sign-in code.", "pocketcontext-wire login-code"},
	"login":          {"login --url URL [--code-stdin]", "Sign in to a remote Wire server.", "pocketcontext-wire login --url http://127.0.0.1:8109"},
	"logout":         {"logout --url URL", "Log out of a remote Wire server.", "pocketcontext-wire logout --url http://127.0.0.1:8109"},
	"tunnel":         {"tunnel serve | forward", "Run a private tailcat tunnel.", "pocketcontext-wire tunnel serve"},
	"help":           {"help [COMMAND]", "Show usage or help for one command.", "pocketcontext-wire help search"},
}

func wantsHelp(argv []string) bool {
	for _, a := range argv {
		if a == "--help" || a == "-h" {
			return true
		}
	}
	return false
}

func helpTopic(argv []string) (string, error) {
	if len(argv) == 0 {
		return "", nil
	}
	topic := strings.TrimSpace(argv[0])
	if _, ok := commandHelp[topic]; !ok {
		return "", fail(2, "unknown help topic %q", topic)
	}
	return topic, nil
}

func printHelp(topic string) error {
	if topic == "" {
		fmt.Fprint(os.Stdout, Usage)
		return nil
	}
	e, ok := commandHelp[topic]
	if !ok {
		return fail(2, "unknown help topic %q", topic)
	}
	fmt.Fprintf(os.Stdout, "Usage: pocketcontext-wire %s\n\n%s\n\nExample:\n  %s\n", e.usage, e.summary, e.example)
	return nil
}
