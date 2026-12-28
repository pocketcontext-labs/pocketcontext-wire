package appconfig

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pocketcontext-labs/pocketcontext-wire/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/pocketcontext/sqlread"
)

var sqliteTagOptions = map[string]string{
	"sqlite_math_functions": "ENABLE_MATH_FUNCTIONS",
	"sqlite_percentile":     "ENABLE_PERCENTILE",
	"sqlite_fts5":           "ENABLE_FTS5",
}

var forbiddenSQLiteTags = []string{"sqlite_icu", "icu", "sqlite_userauth", "sqlite_allow_uri_authority", "sqlite_secure_delete",
	"sqlite_secure_delete_fast", "sqlite_vacuum_full", "sqlite_vacuum_incr", "sqlite_foreign_keys", "sqlite_app_armor", "sqlite_os_trace"}

func buildTags(t *testing.T) map[string]bool {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "build-tags.txt"))
	if err != nil {
		t.Fatal(err)
	}
	tags := map[string]bool{}
	for _, tag := range strings.Split(strings.TrimSpace(string(data)), ",") {
		tags[tag] = true
	}
	return tags
}

func TestSQLiteCompileOptions(t *testing.T) {
	tags := buildTags(t)
	for tag := range sqliteTagOptions {
		if !tags[tag] {
			t.Errorf("build-tags.txt lacks %s", tag)
		}
	}
	for tag := range tags {
		if strings.HasPrefix(tag, "sqlite_") {
			if _, known := sqliteTagOptions[tag]; !known {
				t.Errorf("build-tags.txt enables %s, which this test does not check", tag)
			}
		}
	}
	for _, tag := range forbiddenSQLiteTags {
		if tags[tag] {
			t.Errorf("build-tags.txt must not enable %s", tag)
		}
	}

	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	rows, err := db.Query("SELECT compile_options FROM pragma_compile_options")
	if err != nil {
		t.Fatal(err)
	}
	options := map[string]bool{}
	for rows.Next() {
		var option string
		if err := rows.Scan(&option); err != nil {
			t.Fatal(err)
		}
		option, _, _ = strings.Cut(option, "=")
		options[option] = true
	}
	rows.Close()
	for tag, option := range sqliteTagOptions {
		if option != "" && !options[option] {
			t.Errorf("%s: compile option %s missing", tag, option)
		}
	}
	for _, option := range []string{"USER_AUTHENTICATION", "SECURE_DELETE", "ENABLE_ICU", "DEFAULT_FOREIGN_KEYS", "ENABLE_API_ARMOR"} {
		if options[option] {
			t.Errorf("unexpected compile option %s", option)
		}
	}
	for _, statement := range []string{
		"SELECT round(sqrt(16) + pi(), 2)",
		"SELECT median(value) FROM json_each('[1,2,9]')",
		"CREATE VIRTUAL TABLE probe_fts USING fts5(body)",
		"CREATE TABLE probe(id INTEGER PRIMARY KEY, v)",
		"INSERT INTO probe(v) VALUES (1), (2)",
		"SELECT count(*) FROM pragma_function_list",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Errorf("%s: %v", statement, err)
		}
	}
}

func TestSQLReaderDeniesSQLiteInternalsAndSecrets(t *testing.T) {
	cfg, err := server.LoadConfig(filepath.Join("..", "..", "server.json"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "data.db")
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`PRAGMA journal_mode=WAL;
		CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT, password TEXT, tokenKey TEXT);
		CREATE TABLE ingest_tokens(id TEXT PRIMARY KEY, label TEXT, token_prefix TEXT, token_hash TEXT, last_used_at TEXT, revoked_at TEXT, created TEXT);
		CREATE TABLE wire_settings(id TEXT PRIMARY KEY, key TEXT, value_json TEXT, created TEXT, updated TEXT);
		CREATE TABLE sync_requests(id TEXT PRIMARY KEY, kind TEXT, chat_id TEXT, chat_key TEXT, topic_name TEXT, topic_id TEXT, contact_id TEXT, telegram_url TEXT, status TEXT, result_summary TEXT, requested_at TEXT, claimed_at TEXT, completed_at TEXT, expires_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE contacts(id TEXT PRIMARY KEY, natural_key TEXT, telegram_id TEXT, username TEXT, full_name TEXT, phone TEXT, bio TEXT, is_bot INTEGER, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE chats(id TEXT PRIMARY KEY, natural_key TEXT, chat_key TEXT, chat_type TEXT, title TEXT, username TEXT, member_count INTEGER, description TEXT, list_order INTEGER, is_pinned INTEGER, folder TEXT, last_message_at TEXT, last_message_preview TEXT, last_message_status TEXT, message_count INTEGER, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE chat_topics(id TEXT PRIMARY KEY, natural_key TEXT, chat_id TEXT, topic_id TEXT, title TEXT, list_order INTEGER, is_pinned INTEGER, last_message_at TEXT, last_message_preview TEXT, message_count INTEGER, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE chat_members(id TEXT PRIMARY KEY, natural_key TEXT, chat_id TEXT, contact_id TEXT, role TEXT, status_text TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE messages(id TEXT PRIMARY KEY, natural_key TEXT, chat_id TEXT, message_uid TEXT, topic_name TEXT, sender_contact_id TEXT, sender_name TEXT, sender_username TEXT, body TEXT, reply_to_uid TEXT, reply_sender TEXT, reply_preview TEXT, forwarded_from TEXT, media_type TEXT, media_caption TEXT, link_preview_site TEXT, link_preview_title TEXT, link_preview_desc TEXT, link_preview_url TEXT, reactions TEXT, delivery_status TEXT, sent_at TEXT, sent_precision TEXT, is_from_me INTEGER, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE ingest_runs(id TEXT PRIMARY KEY, source TEXT, surface TEXT, items_received INTEGER, items_upserted INTEGER, items_skipped INTEGER, page_url TEXT, created TEXT);
		CREATE VIRTUAL TABLE messages_fts USING fts5(sender_name, body);
		INSERT INTO users VALUES ('account00000001','account@example.localhost','hash-a','key-a');
		INSERT INTO ingest_tokens VALUES ('tok000000000001','Mac Chrome','wire_ing_1234','deadbeef','','','2026-01-01');
		INSERT INTO chats VALUES ('cht000000000001','tg:-1001','tg:-1001','group','Builders','pcbuilders',42,'Group',1,0,'','2026-01-01','Hi','read',1,'','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO chat_topics VALUES ('top000000000001','topic:cht000000000001:1','cht000000000001','1','General',1,0,'2026-01-01','Hi',1,'2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages VALUES ('msg000000000001','msg:cht000000000001:1','cht000000000001','1','General Chat','','Ada Lovelace','ada','Hello Wire','','','','','','','','','','','','','2026-01-01','exact',0,'extension','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages_fts(sender_name, body) SELECT sender_name, body FROM messages;`); err != nil {
		t.Fatal(err)
	}
	queryCfg := sqlread.Config{Tables: cfg.Tables, Timeout: time.Duration(cfg.TimeoutMS) * time.Millisecond, MaxRows: cfg.MaxRows, MaxBytes: cfg.MaxBytes}
	engine, err := sqlread.New(path, queryCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	ctx := context.Background()

	r, err := engine.Query(ctx, "SELECT title, member_count FROM chats ORDER BY created")
	if err != nil || len(r.Rows) != 1 || r.Rows[0][0] != "Builders" {
		t.Fatalf("allowlisted read: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT median(member_count), sqrt(4) FROM chats"); err != nil || len(r.Rows) != 1 {
		t.Fatalf("math and percentile functions: %#v %v", r.Rows, err)
	}

	denied := []string{
		"SELECT * FROM ingest_tokens",
		"SELECT token_hash FROM ingest_tokens",
		"SELECT * FROM wire_settings",
		"SELECT * FROM sync_requests",
		"SELECT * FROM dbstat",
		"SELECT * FROM pragma_table_info('chats')",
		"SELECT * FROM pragma_compile_options",
		"SELECT * FROM sqlite_schema",
		"SELECT * FROM sqlite_master",
		"SELECT * FROM messages_fts",
		"SELECT * FROM messages_fts_data",
		"SELECT * FROM users",
		"INSERT INTO chats(id, natural_key) VALUES ('x', 'y')",
		"UPDATE chats SET title = 'changed'",
		"DELETE FROM chats",
		"DROP TABLE chats",
		"ATTACH DATABASE ':memory:' AS other",
		"VACUUM INTO 'copy.db'",
		"SELECT 1; DELETE FROM chats",
	}
	for _, query := range denied {
		if r, err := engine.Query(ctx, query); err == nil {
			t.Errorf("reader allowed %q: %#v", query, r.Rows)
		}
	}
}
