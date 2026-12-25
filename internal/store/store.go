package store

import (
	"context"
	"fmt"
	"path"
	"strings"
)

// Store is a simple key/value byte store used by both the CLI and the HTTP API.
type Store interface {
	Put(ctx context.Context, key string, data []byte) error
	Get(ctx context.Context, key string) ([]byte, error)
}

// CleanKey normalizes a key to prevent path traversal.
func CleanKey(key string) (string, error) {
	key = strings.ReplaceAll(key, "\\", "/")
	key = path.Clean("/" + key)
	key = strings.TrimPrefix(key, "/")
	if key == "" || key == "." {
		return "", fmt.Errorf("invalid key %q", key)
	}
	return key, nil
}
