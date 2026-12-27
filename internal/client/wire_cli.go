package client

import (
	"encoding/json"
	"net/http"
	"strings"
)

func (c *Client) WireRead(op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/wire/read", map[string]any{
		"op":    op,
		"input": input,
	})
}

func (c *Client) WireWrite(op string, input map[string]any, idempotencyKey string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/wire/write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
	})
}

func (c *Client) WireAgentWrite(op string, input map[string]any, idempotencyKey, reportedAgent string) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	return c.Must(http.MethodPost, "/api/wire/agent-write", map[string]any{
		"op":              op,
		"input":           input,
		"idempotency_key": idempotencyKey,
		"reported_agent":  reportedAgent,
	})
}

func (c *Client) Search(query string, opts SearchOptions) (any, error) {
	index := strings.TrimSpace(opts.Index)
	if index == "" {
		index = "messages"
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = 20
	}
	body := map[string]any{
		"index":  index,
		"query":  query,
		"limit":  limit,
		"offset": opts.Offset,
	}
	if opts.Generation != "" {
		body["expectedGeneration"] = opts.Generation
	}
	return c.Must(http.MethodPost, "/api/context/search", body)
}

func parseJSONObjectArg(data []byte) (map[string]any, error) {
	if len(data) == 0 {
		return map[string]any{}, nil
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fail(2, "invalid JSON object: %v", err)
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
