package wireruntime

import (
	"errors"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1810900000WireSchema, func(app core.App) error {
		return errors.New("Wire schema rollback requires a deliberate backup restore.")
	}, "1810900000_wire_schema.js")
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
