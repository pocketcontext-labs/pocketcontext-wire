package wireruntime

import (
	"errors"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1810900000WireSchema, func(app core.App) error {
		return errors.New("Wire schema rollback requires a deliberate backup restore.")
	}, "1810900000_wire_schema.js")

	core.AppMigrations.Register(migrate1810900001FixChatTypes, func(app core.App) error {
		return nil
	}, "1810900001_fix_chat_types.js")

	core.AppMigrations.Register(migrate1810900002CleanupContacts, func(app core.App) error {
		return nil
	}, "1810900002_cleanup_contacts.js")

	core.AppMigrations.Register(migrate1810900003WireAvatars, func(app core.App) error {
		return nil
	}, "1810900003_wire_avatars.js")

	core.AppMigrations.Register(migrate1810900004WireListOrder, func(app core.App) error {
		return nil
	}, "1810900004_wire_list_order.js")

	core.AppMigrations.Register(migrate1810900005WireTextLimits, func(app core.App) error {
		return nil
	}, "1810900005_wire_text_limits.js")

	core.AppMigrations.Register(migrate1810900006WireMessageTopics, func(app core.App) error {
		return nil
	}, "1810900006_wire_message_topics.js")

	core.AppMigrations.Register(migrate1810900007WireChatTopics, func(app core.App) error {
		return nil
	}, "1810900007_wire_chat_topics.js")

	core.AppMigrations.Register(migrate1810900008WireChatMembers, func(app core.App) error {
		return nil
	}, "1810900008_wire_chat_members.js")

	core.AppMigrations.Register(migrate1810900009WireRichMessages, func(app core.App) error {
		return nil
	}, "1810900009_wire_rich_messages.js")

	core.AppMigrations.Register(migrate1810900010WireSyncRequests, func(app core.App) error {
		return nil
	}, "1810900010_wire_sync_requests.js")

	core.AppMigrations.Register(migrate1810900011WireSettingsValueLimit, func(app core.App) error {
		return nil
	}, "1810900011_wire_settings_value_limit.js")
}

func migrate1810900011WireSettingsValueLimit(app core.App) error {
	col, err := app.FindCollectionByNameOrId("wire_settings")
	if err != nil || col == nil {
		return err
	}
	tf, ok := col.Fields.GetByName("value_json").(*core.TextField)
	if !ok || tf == nil || tf.Max >= 65536 {
		return nil
	}
	tf.Max = 65536
	return app.Save(col)
}

func migrate1810900010WireSyncRequests(app core.App) error {
	return ensureBaseCollection(app, "sync_requests", func(c *core.Collection) {
		lockedRules(c)
		c.Fields.Add(
			&core.TextField{Name: "kind", Required: true, Max: 32},
			&core.TextField{Name: "chat_id", Max: 64},
			&core.TextField{Name: "chat_key", Max: 128},
			&core.TextField{Name: "topic_name", Max: 256},
			&core.TextField{Name: "topic_id", Max: 64},
			&core.TextField{Name: "contact_id", Max: 64},
			&core.TextField{Name: "telegram_url", Required: true, Max: 512},
			&core.TextField{Name: "status", Required: true, Max: 32},
			&core.TextField{Name: "result_summary", Max: 512},
			&core.TextField{Name: "requested_at", Max: 64},
			&core.TextField{Name: "claimed_at", Max: 64},
			&core.TextField{Name: "completed_at", Max: 64},
			&core.TextField{Name: "expires_at", Max: 64},
		)
		addAutodates(c)
		c.AddIndex("idx_sync_requests_status_req", false, "status, requested_at", "")
	})
}

func migrate1810900009WireRichMessages(app core.App) error {
	if chats, err := app.FindCollectionByNameOrId("chats"); err == nil && chats != nil {
		if chats.Fields.GetByName("last_message_status") == nil {
			chats.Fields.Add(&core.TextField{Name: "last_message_status", Max: 32})
			if err := app.Save(chats); err != nil {
				return err
			}
		}
	}
	msgs, err := app.FindCollectionByNameOrId("messages")
	if err != nil || msgs == nil {
		return err
	}
	changed := false
	addText := func(name string, maxLen int) {
		if msgs.Fields.GetByName(name) == nil {
			msgs.Fields.Add(&core.TextField{Name: name, Max: maxLen})
			changed = true
		}
	}
	addText("reply_sender", 256)
	addText("media_thumb_data", 131072)
	addText("link_preview_site", 256)
	addText("link_preview_title", 512)
	addText("link_preview_desc", 2048)
	addText("link_preview_url", 2048)
	addText("reactions", 4096)
	addText("delivery_status", 32)
	if !changed {
		return nil
	}
	return app.Save(msgs)
}

func migrate1810900008WireChatMembers(app core.App) error {
	if err := ensureBaseCollection(app, "chat_members", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "chat_id", Required: true},
			&core.TextField{Name: "contact_id", Required: true},
			&core.TextField{Name: "role", Max: 128},
			&core.TextField{Name: "status_text", Max: 128},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_chat_members_natural_key", true, "natural_key", "")
		c.AddIndex("idx_chat_members_chat", false, "chat_id", "")
		c.AddIndex("idx_chat_members_contact", false, "contact_id", "")
	}); err != nil {
		return err
	}
	return nil
}

func migrate1810900007WireChatTopics(app core.App) error {
	if err := ensureBaseCollection(app, "chat_topics", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "chat_id", Required: true},
			&core.TextField{Name: "topic_id"},
			&core.TextField{Name: "title", Required: true, Max: 256},
			&core.NumberField{Name: "list_order", OnlyInt: true},
			&core.BoolField{Name: "is_pinned"},
			&core.TextField{Name: "last_message_at"},
			&core.TextField{Name: "last_message_preview", Max: 512},
			&core.NumberField{Name: "message_count", OnlyInt: true},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_chat_topics_natural_key", true, "natural_key", "")
		c.AddIndex("idx_chat_topics_chat_order", false, "chat_id, list_order", "")
	}); err != nil {
		return err
	}
	return nil
}

func migrate1810900006WireMessageTopics(app core.App) error {
	col, err := app.FindCollectionByNameOrId("messages")
	if err != nil || col == nil {
		return err
	}
	if col.Fields.GetByName("topic_name") != nil {
		return nil
	}
	col.Fields.Add(&core.TextField{Name: "topic_name", Max: 256})
	return app.Save(col)
}

func migrate1810900005WireTextLimits(app core.App) error {
	// PocketBase defaults TextField.Max to 5000 when unset, which rejects base64
	// avatar_data URIs (>5 KiB) and long Telegram messages (>5000 chars).
	limitsByCollection := map[string]map[string]int{
		"chats": {
			"avatar_data": 65536,
			"description": 16384,
			"notes":       16384,
		},
		"contacts": {
			"avatar_data": 65536,
			"bio":         16384,
			"notes":       16384,
		},
		"messages": {
			"body":          32768,
			"media_caption": 16384,
			"reply_preview": 2048,
		},
	}
	for colName, fieldLimits := range limitsByCollection {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil || col == nil {
			continue
		}
		changed := false
		for fieldName, wantMax := range fieldLimits {
			if tf, ok := col.Fields.GetByName(fieldName).(*core.TextField); ok && tf != nil {
				if tf.Max < wantMax {
					tf.Max = wantMax
					changed = true
				}
			}
		}
		if changed {
			if err := app.Save(col); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrate1810900004WireListOrder(app core.App) error {
	chats, err := app.FindCollectionByNameOrId("chats")
	if err != nil || chats == nil {
		return err
	}
	changed := false
	if chats.Fields.GetByName("list_order") == nil {
		chats.Fields.Add(&core.NumberField{Name: "list_order", OnlyInt: true})
		changed = true
	}
	if chats.Fields.GetByName("is_pinned") == nil {
		chats.Fields.Add(&core.BoolField{Name: "is_pinned"})
		changed = true
	}
	if chats.GetIndex("idx_chats_list_order") == "" {
		chats.AddIndex("idx_chats_list_order", false, "list_order", "")
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(chats)
}

func migrate1810900003WireAvatars(app core.App) error {
	for _, name := range []string{"chats", "contacts"} {
		col, err := app.FindCollectionByNameOrId(name)
		if err != nil || col == nil {
			continue
		}
		if col.Fields.GetByName("avatar_data") == nil {
			col.Fields.Add(&core.TextField{Name: "avatar_data"})
			if err := app.Save(col); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrate1810900001FixChatTypes(app core.App) error {
	// Negative Telegram peer IDs (-... / -100...) are always groups or channels,
	// never DMs. Repair any rows captured before negative-ID classification was fixed.
	_, err := app.DB().NewQuery(
		`UPDATE chats
		 SET chat_type = 'group'
		 WHERE (chat_key LIKE 'tg:-%' OR natural_key LIKE 'tg:-%')
		   AND lower(COALESCE(chat_type, '')) IN ('', 'dm')`,
	).Execute()
	return err
}

func migrate1810900002CleanupContacts(app core.App) error {
	// 1. Remove bogus self/placeholder contacts ("Me", "Unknown", "Deleted Account") without real IDs.
	var badRows []struct {
		ID string `db:"id"`
	}
	if err := app.DB().NewQuery(
		`SELECT id FROM contacts
		 WHERE TRIM(COALESCE(telegram_id, '')) = ''
		   AND TRIM(COALESCE(username, '')) = ''
		   AND TRIM(COALESCE(phone, '')) = ''
		   AND lower(TRIM(COALESCE(full_name, ''))) IN ('me', 'unknown', 'deleted account', 'account eliminato', 'saved messages', 'messaggi salvati', '')`,
	).All(&badRows); err != nil {
		return err
	}
	for _, r := range badRows {
		_, _ = app.DB().NewQuery(`UPDATE messages SET sender_contact_id = '' WHERE sender_contact_id = {:id}`).Bind(map[string]any{"id": r.ID}).Execute()
		_, _ = app.DB().NewQuery(`DELETE FROM contacts WHERE id = {:id}`).Bind(map[string]any{"id": r.ID}).Execute()
	}

	// 2. Deduplicate contacts sharing the same full_name (e.g. a name:... fallback alongside a tg:... row).
	var allContacts []struct {
		ID         string `db:"id"`
		TelegramID string `db:"telegram_id"`
		Username   string `db:"username"`
		FullName   string `db:"full_name"`
		Phone      string `db:"phone"`
		Bio        string `db:"bio"`
		Notes      string `db:"notes"`
	}
	if err := app.DB().NewQuery(
		`SELECT id, COALESCE(telegram_id,'') AS telegram_id, COALESCE(username,'') AS username,
		        COALESCE(full_name,'') AS full_name, COALESCE(phone,'') AS phone,
		        COALESCE(bio,'') AS bio, COALESCE(notes,'') AS notes
		 FROM contacts
		 WHERE TRIM(COALESCE(full_name, '')) != ''
		 ORDER BY (TRIM(COALESCE(telegram_id, '')) != '') DESC,
		          (TRIM(COALESCE(username, '')) != '') DESC,
		          LENGTH(COALESCE(bio, '')) DESC,
		          created ASC`,
	).All(&allContacts); err != nil {
		return err
	}
	canonicalByName := map[string]struct {
		ID         string
		TelegramID string
	}{}
	for _, c := range allContacts {
		key := strings.ToLower(strings.TrimSpace(c.FullName))
		if key == "" {
			continue
		}
		keeper, exists := canonicalByName[key]
		if !exists {
			canonicalByName[key] = struct {
				ID         string
				TelegramID string
			}{ID: c.ID, TelegramID: strings.TrimSpace(c.TelegramID)}
			continue
		}
		// Only merge when the duplicate has no conflicting telegram_id.
		dupTg := strings.TrimSpace(c.TelegramID)
		if dupTg != "" && keeper.TelegramID != "" && dupTg != keeper.TelegramID {
			continue
		}
		if keeperRec, err := app.FindRecordById("contacts", keeper.ID); err == nil && keeperRec != nil {
			setIfEmpty(keeperRec, "telegram_id", dupTg)
			setIfEmpty(keeperRec, "username", strings.TrimSpace(c.Username))
			setIfEmpty(keeperRec, "phone", strings.TrimSpace(c.Phone))
			if len(strings.TrimSpace(c.Bio)) > len(keeperRec.GetString("bio")) {
				keeperRec.Set("bio", strings.TrimSpace(c.Bio))
			}
			if len(strings.TrimSpace(c.Notes)) > len(keeperRec.GetString("notes")) {
				keeperRec.Set("notes", strings.TrimSpace(c.Notes))
			}
			_ = app.Save(keeperRec)
		}
		_, _ = app.DB().NewQuery(`UPDATE messages SET sender_contact_id = {:keep} WHERE sender_contact_id = {:dup}`).
			Bind(map[string]any{"keep": keeper.ID, "dup": c.ID}).Execute()
		_, _ = app.DB().NewQuery(`DELETE FROM contacts WHERE id = {:dup}`).
			Bind(map[string]any{"dup": c.ID}).Execute()
	}

	return nil
}

func strPtr(s string) *string { return &s }

func ownerOnlyRules(c *core.Collection) {
	rule := "@request.auth.collectionName = 'users'"
	c.ListRule = strPtr(rule)
	c.ViewRule = strPtr(rule)
	c.CreateRule = strPtr(rule)
	c.UpdateRule = strPtr(rule)
	c.DeleteRule = nil
}

func lockedRules(c *core.Collection) {
	c.ListRule = nil
	c.ViewRule = nil
	c.CreateRule = nil
	c.UpdateRule = nil
	c.DeleteRule = nil
}

func addAutodates(c *core.Collection) {
	c.Fields.Add(
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
}

func addCreatedOnly(c *core.Collection) {
	c.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
}

func ensureBaseCollection(app core.App, name string, setup func(*core.Collection)) error {
	if _, err := app.FindCollectionByNameOrId(name); err == nil {
		return nil
	}
	c := core.NewBaseCollection(name)
	setup(c)
	return app.Save(c)
}

func migrate1810900000WireSchema(app core.App) error {
	if err := ensureBaseCollection(app, "contacts", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "telegram_id"},
			&core.TextField{Name: "username"},
			&core.TextField{Name: "full_name"},
			&core.TextField{Name: "phone"},
			&core.TextField{Name: "bio"},
			&core.BoolField{Name: "is_bot"},
			&core.TextField{Name: "notes"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_contacts_natural_key", true, "natural_key", "")
		c.AddIndex("idx_contacts_username", false, "username", "")
		c.AddIndex("idx_contacts_telegram_id", false, "telegram_id", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "chats", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "chat_key"},
			&core.TextField{Name: "chat_type"},
			&core.TextField{Name: "title"},
			&core.TextField{Name: "username"},
			&core.NumberField{Name: "member_count", OnlyInt: true},
			&core.TextField{Name: "description"},
			&core.TextField{Name: "folder"},
			&core.TextField{Name: "last_message_at"},
			&core.TextField{Name: "last_message_preview"},
			&core.NumberField{Name: "message_count", OnlyInt: true},
			&core.TextField{Name: "notes"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_chats_natural_key", true, "natural_key", "")
		c.AddIndex("idx_chats_username", false, "username", "")
		c.AddIndex("idx_chats_last_msg", false, "last_message_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "messages", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "chat_id", Required: true},
			&core.TextField{Name: "message_uid"},
			&core.TextField{Name: "sender_contact_id"},
			&core.TextField{Name: "sender_name"},
			&core.TextField{Name: "sender_username"},
			&core.TextField{Name: "body"},
			&core.TextField{Name: "reply_to_uid"},
			&core.TextField{Name: "reply_preview"},
			&core.TextField{Name: "forwarded_from"},
			&core.TextField{Name: "media_type"},
			&core.TextField{Name: "media_caption"},
			&core.TextField{Name: "sent_at"},
			&core.TextField{Name: "sent_precision"},
			&core.BoolField{Name: "is_from_me"},
			&core.TextField{Name: "source"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_messages_natural_key", true, "natural_key", "")
		c.AddIndex("idx_messages_chat", false, "chat_id", "")
		c.AddIndex("idx_messages_sent_at", false, "sent_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "ingest_runs", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "source", Required: true},
			&core.TextField{Name: "surface"},
			&core.NumberField{Name: "items_received", OnlyInt: true},
			&core.NumberField{Name: "items_upserted", OnlyInt: true},
			&core.NumberField{Name: "items_skipped", OnlyInt: true},
			&core.TextField{Name: "page_url"},
		)
		addCreatedOnly(c)
	}); err != nil {
		return err
	}

	// Internal security-sensitive tables: NEVER in server.json, locked REST rules,
	// scrubbed from portable backups.
	if err := ensureBaseCollection(app, "ingest_tokens", func(c *core.Collection) {
		lockedRules(c)
		c.Fields.Add(
			&core.TextField{Name: "label", Required: true},
			&core.TextField{Name: "token_prefix", Required: true},
			&core.TextField{Name: "token_hash", Required: true, Hidden: true},
			&core.TextField{Name: "last_used_at"},
			&core.TextField{Name: "revoked_at"},
		)
		addCreatedOnly(c)
		c.AddIndex("idx_ingest_tokens_hash", true, "token_hash", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "wire_settings", func(c *core.Collection) {
		lockedRules(c)
		c.Fields.Add(
			&core.TextField{Name: "key", Required: true},
			&core.TextField{Name: "value_json"},
		)
		addAutodates(c)
		c.AddIndex("idx_wire_settings_key", true, "key", "")
	}); err != nil {
		return err
	}

	return nil
}
