package client

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/database"
	assets "github.com/pocketcontext-labs/pocketcontext-wire"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/appconfig"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/buildinfo"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-wire/internal/wireruntime"
)

func TestMCPToolSchemaCoversAllOps(t *testing.T) {
	readField, ok := reflect.TypeOf(mcpWireReadInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpWireReadInput.Op field missing")
	}
	readSchema := readField.Tag.Get("jsonschema")
	for _, op := range wireruntime.ReadOps() {
		if !strings.Contains(readSchema, op) {
			t.Errorf("mcpWireReadInput.Op jsonschema tag missing read op %q (tag=%q)", op, readSchema)
		}
		if !strings.Contains(mcpInstructions, op) {
			t.Errorf("mcpInstructions missing read op %q", op)
		}
	}

	writeField, ok := reflect.TypeOf(mcpWireWriteInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpWireWriteInput.Op field missing")
	}
	writeSchema := writeField.Tag.Get("jsonschema")
	for _, op := range wireruntime.WriteOps() {
		if !strings.Contains(writeSchema, op) {
			t.Errorf("mcpWireWriteInput.Op jsonschema tag missing write op %q (tag=%q)", op, writeSchema)
		}
		if !strings.Contains(mcpInstructions, op) {
			t.Errorf("mcpInstructions missing write op %q", op)
		}
	}

	for _, endpoint := range []string{"/api/wire/portable-backup", "/api/wire/portable-restore"} {
		if !strings.Contains(mcpInstructions, endpoint) {
			t.Errorf("mcpInstructions missing portable backup endpoint %q", endpoint)
		}
	}
}

func newParityTestEnv(t *testing.T) (*tests.TestApp, http.Handler, string) {
	t.Helper()

	app, err := tests.NewTestAppWithConfig(core.BaseAppConfig{
		DataDir:   t.TempDir(),
		DBConnect: database.Connect,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Cleanup)

	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		usersCol = core.NewAuthCollection("users")
		if err := app.Save(usersCol); err != nil {
			t.Fatal(err)
		}
	}
	owner := core.NewRecord(usersCol)
	owner.SetEmail("owner@wire.example.test")
	owner.SetPassword("StrongPassphrase!123456")
	if err := app.Save(owner); err != nil {
		t.Fatal(err)
	}
	token, err := owner.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}

	serverJSON, err := assets.Assets.ReadFile("server.json")
	if err != nil {
		t.Fatal(err)
	}
	server.RegisterDatabaseBytes(app, serverJSON, "")
	if err := wireruntime.Register(app, appserver.RegisterContext{}); err != nil {
		t.Fatal(err)
	}

	r, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: r}); err != nil {
		t.Fatal(err)
	}
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	return app, mux, token
}

func seedParityArchive(t *testing.T, app core.App) (chatID, contactID, messageID string) {
	t.Helper()
	pinned := true
	_, err := wireruntime.IngestBatch(app, wireruntime.IngestBatchRequest{
		Source:  "extension",
		Surface: "telegram_web_a",
		PageURL: "https://web.telegram.org/a/#-100777888",
		Contacts: []wireruntime.ContactInput{
			{
				TelegramID: "424242",
				Username:   "@ada_wire",
				FullName:   "Ada Lovelace",
				Bio:        "Analytical Engine architect",
			},
		},
		Chats: []wireruntime.ChatInput{
			{
				ChatKey:            "-100777888",
				ChatType:           "group",
				Title:              "Wire Parity Builders",
				Username:           "@wireparity",
				MemberCount:        12,
				ListOrder:          1,
				IsPinned:           &pinned,
				LastMessageAt:      "2026-12-28T10:00:00Z",
				LastMessagePreview: "Shipped full MCP parity",
				LastMessageStatus:  "read",
			},
			{
				ChatKey:  "991122",
				ChatType: "dm",
				Title:    "Pending Enrichment DM",
			},
		},
		Topics: []wireruntime.ChatTopicInput{
			{
				ChatKey:            "-100777888",
				ChatTitle:          "Wire Parity Builders",
				TopicID:            "42",
				Title:              "Releases",
				ListOrder:          1,
				IsPinned:           &pinned,
				LastMessageAt:      "2026-12-28T10:00:00Z",
				LastMessagePreview: "Shipped full MCP parity",
			},
		},
		Members: []wireruntime.ChatMemberInput{
			{
				ChatKey:    "-100777888",
				ChatTitle:  "Wire Parity Builders",
				TelegramID: "424242",
				Username:   "@ada_wire",
				FullName:   "Ada Lovelace",
				Role:       "admin",
				StatusText: "online",
			},
		},
		Messages: []wireruntime.MessageInput{
			{
				ChatKey:          "-100777888",
				ChatTitle:        "Wire Parity Builders",
				ChatType:         "group",
				MessageUID:       "9001",
				TopicName:        "Releases",
				SenderTelegramID: "424242",
				SenderUsername:   "@ada_wire",
				SenderName:       "Ada Lovelace",
				Body:             "Shipped full MCP parity across Wire",
				ReplySender:      "Grace Hopper",
				ReplyPreview:     "Ready for parity check?",
				LinkPreviewSite:  "PocketContext",
				LinkPreviewTitle: "Wire Release",
				LinkPreviewDesc:  "Full SQL and MCP coverage",
				LinkPreviewURL:   "https://www.pocketcontext.com/wire",
				MediaThumbData:   "data:image/webp;base64,AAAA",
				Reactions:        "🔥 3",
				DeliveryStatus:   "read",
				SentAt:           "2026-12-28T10:00:00Z",
				SentPrecision:    "exact",
			},
		},
	}, "extension")
	if err != nil {
		t.Fatalf("seed IngestBatch failed: %v", err)
	}

	chats, err := app.FindRecordsByFilter("chats", "chat_key = 'tg:-100777888'", "", 1, 0)
	if err != nil || len(chats) != 1 {
		t.Fatalf("seed chat lookup failed: len=%d err=%v", len(chats), err)
	}
	contacts, err := app.FindRecordsByFilter("contacts", "telegram_id = '424242'", "", 1, 0)
	if err != nil || len(contacts) != 1 {
		t.Fatalf("seed contact lookup failed: len=%d err=%v", len(contacts), err)
	}
	msgs, err := app.FindRecordsByFilter("messages", "message_uid = '9001'", "", 1, 0)
	if err != nil || len(msgs) != 1 {
		t.Fatalf("seed message lookup failed: len=%d err=%v", len(msgs), err)
	}
	return chats[0].Id, contacts[0].Id, msgs[0].Id
}

func TestDispatchReadCoversEveryReadOp(t *testing.T) {
	app, _, _ := newParityTestEnv(t)
	chatID, contactID, msgID := seedParityArchive(t, app)

	inputs := map[string]map[string]any{
		"chat.get":    {"id": chatID},
		"chat.members": {"id": chatID},
		"contact.get": {"id": contactID},
		"message.get": {"id": msgID},
	}

	req := httptest.NewRequest(http.MethodPost, "https://wire.example.test/api/wire/read", nil)
	for _, op := range wireruntime.ReadOps() {
		res, err := wireruntime.DispatchRead(app, req, op, inputs[op])
		if err != nil {
			if strings.Contains(err.Error(), "unknown read op") {
				t.Fatalf("ReadOps() op %q returned unknown read op: %v", op, err)
			}
			t.Fatalf("DispatchRead(%q) failed unexpectedly: %v", op, err)
		}
		if res == nil {
			t.Fatalf("DispatchRead(%q) returned nil result", op)
		}
	}

	// Verify DispatchWrite recognizes every WriteOps() entry (never returns "unknown write op").
	for _, op := range wireruntime.WriteOps() {
		_, err := wireruntime.DispatchWrite(app, req, op, map[string]any{}, "agent", "parity-test", "")
		if err != nil && strings.Contains(err.Error(), "unknown write op") {
			t.Fatalf("WriteOps() op %q returned unknown write op: %v", op, err)
		}
	}
}

func callMCPTool(t *testing.T, handler http.Handler, token, toolName string, arguments map[string]any) (map[string]any, bool) {
	t.Helper()
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": arguments,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "https://wire.example.test/mcp", bytes.NewReader(body))
	req.Host = "wire.example.test"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	caller := &mcpCaller{ctx: req.Context(), host: "wire.example.test", token: token}
	req = req.WithContext(context.WithValue(req.Context(), mcpRequestContextKey{}, caller))

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("MCP tool %s returned HTTP %d: %s", toolName, rec.Code, rec.Body.String())
	}

	var rpcResp struct {
		Result *struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpcResp); err != nil {
		t.Fatalf("MCP tool %s invalid JSON-RPC response: %v\nbody=%s", toolName, err, rec.Body.String())
	}
	if rpcResp.Error != nil {
		return map[string]any{"error": rpcResp.Error.Message}, true
	}
	if rpcResp.Result == nil || len(rpcResp.Result.Content) == 0 {
		t.Fatalf("MCP tool %s returned empty content: %s", toolName, rec.Body.String())
	}
	text := rpcResp.Result.Content[0].Text
	if rpcResp.Result.IsError {
		return map[string]any{"error": text}, true
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		t.Fatalf("MCP tool %s returned non-JSON text %q: %v", toolName, text, err)
	}
	return out, false
}

func TestMCPEndToEndParity(t *testing.T) {
	app, apiMux, token := newParityTestEnv(t)
	chatID, contactID, msgID := seedParityArchive(t, app)

	cfg, err := appconfig.LoadPublicConfig()
	if err != nil {
		t.Fatal(err)
	}
	mcpSrv := mcp.NewServer(&mcp.Implementation{Name: appconfig.Identity.DisplayName, Version: buildinfo.Version}, &mcp.ServerOptions{
		Instructions: mcpInstructions,
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	addMCPTools(mcpSrv, apiMux, cfg)
	mcpHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return mcpSrv }, &mcp.StreamableHTTPOptions{
		Stateless:                  true,
		JSONResponse:               true,
		MaxRequestBodyBytes:        mcpInputLimit,
		DisableLocalhostProtection: true,
	})

	// 1. wire_read: workspace.info
	info, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{"op": "workspace.info"})
	if isErr {
		t.Fatalf("workspace.info failed: %+v", info)
	}
	readOpsRaw, _ := info["read_ops"].([]any)
	writeOpsRaw, _ := info["write_ops"].([]any)
	if len(readOpsRaw) != len(wireruntime.ReadOps()) {
		t.Fatalf("workspace.info read_ops len=%d, want %d", len(readOpsRaw), len(wireruntime.ReadOps()))
	}
	if len(writeOpsRaw) != len(wireruntime.WriteOps()) {
		t.Fatalf("workspace.info write_ops len=%d, want %d", len(writeOpsRaw), len(wireruntime.WriteOps()))
	}
	pbInfo, _ := info["portable_backup"].(map[string]any)
	if pbInfo["format"] != "drop-backup/v1" || pbInfo["backup_path"] != "/api/wire/portable-backup" || pbInfo["restore_path"] != "/api/wire/portable-restore" {
		t.Fatalf("unexpected workspace.info portable_backup: %+v", pbInfo)
	}

	// 2. wire_read: stats.overview, search.global, chat.list, chat.members, message.get, enrichment.queue, sync.status
	stats, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{"op": "stats.overview"})
	if isErr || stats["counts"] == nil {
		t.Fatalf("stats.overview failed: isErr=%v res=%+v", isErr, stats)
	}

	globalRes, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{
		"op":    "search.global",
		"input": map[string]any{"query": "parity"},
	})
	if isErr {
		t.Fatalf("search.global failed: res=%+v", globalRes)
	}
	if globalHits, _ := globalRes["hits"].([]any); len(globalHits) < 1 {
		t.Fatalf("search.global expected >= 1 hit, got res=%+v", globalRes)
	}

	chatsRes, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{"op": "chat.list"})
	if isErr || len(chatsRes["items"].([]any)) < 1 {
		t.Fatalf("chat.list failed: isErr=%v res=%+v", isErr, chatsRes)
	}

	membersRes, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{
		"op":    "chat.members",
		"input": map[string]any{"id": chatID},
	})
	if isErr || len(membersRes["members"].([]any)) != 1 {
		t.Fatalf("chat.members failed: isErr=%v res=%+v", isErr, membersRes)
	}

	msgByID, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{
		"op":    "message.get",
		"input": map[string]any{"id": msgID},
	})
	if isErr {
		t.Fatalf("message.get by id failed: %+v", msgByID)
	}
	msgObj, _ := msgByID["message"].(map[string]any)
	chatObj, _ := msgByID["chat"].(map[string]any)
	if msgObj["id"] != msgID || chatObj["id"] != chatID {
		t.Fatalf("message.get by id returned wrong message/chat: %+v", msgByID)
	}

	msgByUID, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{
		"op":    "message.get",
		"input": map[string]any{"message_uid": "9001", "chat_id": chatID},
	})
	if isErr {
		t.Fatalf("message.get by message_uid failed: %+v", msgByUID)
	}
	if m, _ := msgByUID["message"].(map[string]any); m["id"] != msgID {
		t.Fatalf("message.get by message_uid returned wrong message: %+v", msgByUID)
	}

	enrichRes, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{"op": "enrichment.queue"})
	if isErr || enrichRes["counts"] == nil {
		t.Fatalf("enrichment.queue failed: isErr=%v res=%+v", isErr, enrichRes)
	}

	syncStatusBefore, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{"op": "sync.status"})
	if isErr || syncStatusBefore == nil {
		t.Fatalf("sync.status failed: isErr=%v res=%+v", isErr, syncStatusBefore)
	}

	// 3. wire_write: chat.note, contact.note, sync.request
	chatNoteRes, isErr := callMCPTool(t, mcpHandler, token, "wire_write", map[string]any{
		"op":    "chat.note",
		"input": map[string]any{"id": chatID, "notes": "MCP parity verified"},
	})
	if isErr {
		t.Fatalf("chat.note failed: %+v", chatNoteRes)
	}
	if ch, _ := chatNoteRes["chat"].(map[string]any); ch["notes"] != "MCP parity verified" {
		t.Fatalf("chat.note did not persist: %+v", chatNoteRes)
	}

	contactNoteRes, isErr := callMCPTool(t, mcpHandler, token, "wire_write", map[string]any{
		"op":    "contact.note",
		"input": map[string]any{"id": contactID, "notes": "Key Wire contributor"},
	})
	if isErr {
		t.Fatalf("contact.note failed: %+v", contactNoteRes)
	}
	if c, _ := contactNoteRes["contact"].(map[string]any); c["notes"] != "Key Wire contributor" {
		t.Fatalf("contact.note did not persist: %+v", contactNoteRes)
	}

	syncReqRes, isErr := callMCPTool(t, mcpHandler, token, "wire_write", map[string]any{
		"op":    "sync.request",
		"input": map[string]any{"kind": "chat", "chat_id": chatID},
	})
	if isErr {
		t.Fatalf("sync.request failed: %+v", syncReqRes)
	}
	reqObj, _ := syncReqRes["request"].(map[string]any)
	reqID, _ := reqObj["id"].(string)
	if reqID == "" {
		t.Fatalf("sync.request did not return request.id: %+v", syncReqRes)
	}
	syncStatusAfter, isErr := callMCPTool(t, mcpHandler, token, "wire_read", map[string]any{
		"op":    "sync.status",
		"input": map[string]any{"id": reqID},
	})
	if isErr {
		t.Fatalf("sync.status(id) failed: %+v", syncStatusAfter)
	}

	// 4. wire_search
	searchRes, isErr := callMCPTool(t, mcpHandler, token, "wire_search", map[string]any{
		"index": "messages",
		"query": "parity",
	})
	if isErr {
		t.Fatalf("wire_search failed: %+v", searchRes)
	}
	hits, _ := searchRes["results"].([]any)
	if len(hits) < 1 {
		// Fall back to checking "hits" or "items" depending on search payload shape.
		if raw, _ := json.Marshal(searchRes); !strings.Contains(string(raw), msgID) {
			t.Fatalf("wire_search did not return seeded message %s: %s", msgID, string(raw))
		}
	}

	// 5. wire_schema: chat_topics present, rich message columns present, secret tables & binary blobs absent
	schemaRes, isErr := callMCPTool(t, mcpHandler, token, "wire_schema", map[string]any{})
	if isErr {
		t.Fatalf("wire_schema failed: %+v", schemaRes)
	}
	tablesSlice, _ := schemaRes["tables"].([]any)
	tableCols := map[string]map[string]bool{}
	for _, rawTbl := range tablesSlice {
		tbl, _ := rawTbl.(map[string]any)
		name, _ := tbl["name"].(string)
		if name == "" {
			continue
		}
		cols := map[string]bool{}
		if rawCols, ok := tbl["columns"].([]any); ok {
			for _, rawCol := range rawCols {
				if cm, ok := rawCol.(map[string]any); ok {
					if cn, ok := cm["name"].(string); ok {
						cols[cn] = true
					}
				} else if cn, ok := rawCol.(string); ok {
					cols[cn] = true
				}
			}
		}
		tableCols[name] = cols
	}
	if _, ok := tableCols["chat_topics"]; !ok {
		t.Fatalf("wire_schema missing chat_topics table: %+v", schemaRes)
	}
	for _, secret := range []string{"users", "ingest_tokens", "wire_settings", "sync_requests"} {
		if _, exists := tableCols[secret]; exists {
			t.Fatalf("wire_schema MUST NOT expose secret table %q", secret)
		}
	}
	msgColSet := tableCols["messages"]
	for _, wantCol := range []string{"reply_sender", "link_preview_site", "link_preview_title", "link_preview_desc", "link_preview_url", "reactions", "delivery_status"} {
		if !msgColSet[wantCol] {
			t.Errorf("wire_schema messages table missing expected column %q", wantCol)
		}
	}
	if msgColSet["media_thumb_data"] {
		t.Errorf("wire_schema messages table must NOT expose binary/base64 column media_thumb_data")
	}
	for _, tblName := range []string{"chats", "contacts"} {
		if tableCols[tblName]["avatar_data"] {
			t.Errorf("wire_schema %s table must NOT expose binary/base64 column avatar_data", tblName)
		}
	}

	// 6. wire_query: SELECT count(*) FROM chat_topics works; secret tables denied
	queryRes, isErr := callMCPTool(t, mcpHandler, token, "wire_query", map[string]any{
		"sql": "SELECT count(*) AS n FROM chat_topics",
	})
	if isErr {
		t.Fatalf("wire_query on chat_topics failed: %+v", queryRes)
	}
	rows, _ := queryRes["rows"].([]any)
	if len(rows) != 1 {
		t.Fatalf("wire_query expected 1 row, got %+v", queryRes)
	}
	firstRow, _ := rows[0].([]any)
	if len(firstRow) != 1 || firstRow[0] != float64(1) {
		t.Fatalf("wire_query chat_topics count expected [1], got %+v", firstRow)
	}

	richQueryRes, isErr := callMCPTool(t, mcpHandler, token, "wire_query", map[string]any{
		"sql": "SELECT reply_sender, link_preview_site, link_preview_title, reactions, delivery_status FROM messages",
	})
	if isErr {
		t.Fatalf("wire_query on rich messages columns failed: %+v", richQueryRes)
	}

	if deniedRes, deniedErr := callMCPTool(t, mcpHandler, token, "wire_query", map[string]any{
		"sql": "SELECT * FROM ingest_tokens",
	}); !deniedErr {
		t.Fatalf("wire_query MUST deny ingest_tokens, got: %+v", deniedRes)
	}
}
