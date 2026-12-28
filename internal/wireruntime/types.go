package wireruntime

import "net/http"

type apiError struct {
	Status  int
	Message string
}

func (e *apiError) Error() string { return e.Message }

func badRequest(msg string) error { return &apiError{Status: http.StatusBadRequest, Message: msg} }
func notFound(msg string) error   { return &apiError{Status: http.StatusNotFound, Message: msg} }

// IngestBatchRequest is accepted by POST /api/ingest/batch and wire_write ingest.batch.
type IngestBatchRequest struct {
	Source     string         `json:"source,omitempty"`
	Surface    string         `json:"surface,omitempty"`
	PageURL    string         `json:"page_url,omitempty"`
	ObservedAt string         `json:"observed_at,omitempty"`
	Contacts   []ContactInput    `json:"contacts,omitempty"`
	Chats      []ChatInput       `json:"chats,omitempty"`
	Topics     []ChatTopicInput  `json:"topics,omitempty"`
	Members    []ChatMemberInput `json:"members,omitempty"`
	Messages   []MessageInput    `json:"messages,omitempty"`
}

type ChatMemberInput struct {
	ChatKey    string `json:"chat_key,omitempty"`
	ChatTitle  string `json:"chat_title,omitempty"`
	TelegramID string `json:"telegram_id,omitempty"`
	Username   string `json:"username,omitempty"`
	FullName   string `json:"full_name,omitempty"`
	Phone      string `json:"phone,omitempty"`
	Bio        string `json:"bio,omitempty"`
	AvatarData string `json:"avatar_data,omitempty"`
	Role       string `json:"role,omitempty"`
	StatusText string `json:"status_text,omitempty"`
	IsBot      bool   `json:"is_bot,omitempty"`
}

type ChatTopicInput struct {
	ChatKey            string `json:"chat_key,omitempty"`
	ChatTitle          string `json:"chat_title,omitempty"`
	TopicID            string `json:"topic_id,omitempty"`
	Title              string `json:"title,omitempty"`
	ListOrder          int    `json:"list_order,omitempty"`
	IsPinned           *bool  `json:"is_pinned,omitempty"`
	LastMessageAt      string `json:"last_message_at,omitempty"`
	LastMessagePreview string `json:"last_message_preview,omitempty"`
}

type ContactInput struct {
	TelegramID string `json:"telegram_id,omitempty"`
	Username   string `json:"username,omitempty"`
	FullName   string `json:"full_name,omitempty"`
	Phone      string `json:"phone,omitempty"`
	Bio        string `json:"bio,omitempty"`
	AvatarData string `json:"avatar_data,omitempty"`
	IsBot      bool   `json:"is_bot,omitempty"`
	Notes      string `json:"notes,omitempty"`
}

type ChatInput struct {
	ChatKey            string `json:"chat_key,omitempty"`
	ChatType           string `json:"chat_type,omitempty"`
	Title              string `json:"title,omitempty"`
	Username           string `json:"username,omitempty"`
	MemberCount        int    `json:"member_count,omitempty"`
	Description        string `json:"description,omitempty"`
	AvatarData         string `json:"avatar_data,omitempty"`
	ListOrder          int    `json:"list_order,omitempty"`
	IsPinned           *bool  `json:"is_pinned,omitempty"`
	Folder             string `json:"folder,omitempty"`
	LastMessageAt      string `json:"last_message_at,omitempty"`
	LastMessagePreview string `json:"last_message_preview,omitempty"`
	LastMessageStatus  string `json:"last_message_status,omitempty"`
	Notes              string `json:"notes,omitempty"`
}

type MessageInput struct {
	ChatKey          string `json:"chat_key,omitempty"`
	ChatTitle        string `json:"chat_title,omitempty"`
	ChatType         string `json:"chat_type,omitempty"`
	ChatUsername     string `json:"chat_username,omitempty"`
	MessageUID       string `json:"message_uid,omitempty"`
	TopicName        string `json:"topic_name,omitempty"`
	SenderTelegramID string `json:"sender_telegram_id,omitempty"`
	SenderUsername   string `json:"sender_username,omitempty"`
	SenderName       string `json:"sender_name,omitempty"`
	Body             string `json:"body"`
	ReplyToUID       string `json:"reply_to_uid,omitempty"`
	ReplySender      string `json:"reply_sender,omitempty"`
	ReplyPreview     string `json:"reply_preview,omitempty"`
	ForwardedFrom    string `json:"forwarded_from,omitempty"`
	MediaType        string `json:"media_type,omitempty"`
	MediaCaption     string `json:"media_caption,omitempty"`
	MediaThumbData   string `json:"media_thumb_data,omitempty"`
	LinkPreviewSite  string `json:"link_preview_site,omitempty"`
	LinkPreviewTitle string `json:"link_preview_title,omitempty"`
	LinkPreviewDesc  string `json:"link_preview_desc,omitempty"`
	LinkPreviewURL   string `json:"link_preview_url,omitempty"`
	Reactions        string `json:"reactions,omitempty"`
	DeliveryStatus   string `json:"delivery_status,omitempty"`
	SentAt           string `json:"sent_at,omitempty"`
	SentPrecision    string `json:"sent_precision,omitempty"`
	IsFromMe         bool   `json:"is_from_me,omitempty"`
	Source           string `json:"source,omitempty"`
}

type IngestResult struct {
	RunID         string         `json:"run_id"`
	Source        string         `json:"source"`
	Surface       string         `json:"surface"`
	ItemsReceived int            `json:"items_received"`
	ItemsUpserted int            `json:"items_upserted"`
	ItemsSkipped  int            `json:"items_skipped"`
	Counts        map[string]int `json:"counts"`
}

type IngestTokenMeta struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	TokenPrefix string `json:"token_prefix"`
	LastUsedAt  string `json:"last_used_at"`
	RevokedAt   string `json:"revoked_at"`
	Created     string `json:"created"`
}
