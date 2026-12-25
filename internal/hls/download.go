package hls

import (
	"context"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strings"

	"vidodi/internal/httpclient"
	"vidodi/internal/store"
)

const (
	streamBase      = "https://serverhoss.com/stream.php?bucket=vidoyhls&id="
	maxSegmentBytes = 128 << 20 // 128 MiB per segment safeguard
)

var (
	itemRe       = regexp.MustCompile(`href="/d/([a-z0-9]+)"`)
	paginationRe = regexp.MustCompile(`href="([^"]*\?p=[^"]*)"`)
	masterRe     = regexp.MustCompile(`(https://[^"'\s]+\.m3u8)`)
)

// IsFolderURL reports whether a URL looks like a serverhoss folder listing.
func IsFolderURL(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	return strings.Contains(u.Path, "/f/") || u.Hostname() == "serverhoss.com"
}

func extractIDs(html string) []string {
	matches := itemRe.FindAllStringSubmatch(html, -1)
	seen := map[string]bool{}
	var ids []string
	for _, m := range matches {
		if !seen[m[1]] {
			seen[m[1]] = true
			ids = append(ids, m[1])
		}
	}
	return ids
}

func extractPaginationURLs(html string) []string {
	matches := paginationRe.FindAllStringSubmatch(html, -1)
	seen := map[string]bool{}
	var urls []string
	for _, m := range matches {
		if !seen[m[1]] {
			seen[m[1]] = true
			urls = append(urls, m[1])
		}
	}
	return urls
}

func getMasterM3U8(id string) (string, bool) {
	html, err := httpclient.Get(streamBase + id)
	if err != nil {
		return "", false
	}
	if m := masterRe.FindStringSubmatch(html); m != nil {
		return m[1], true
	}
	return "", false
}

func resolveRelative(baseURL, ref string) string {
	if strings.HasPrefix(ref, "http") {
		return ref
	}
	base, err := url.Parse(baseURL)
	if err != nil {
		return ref
	}
	refURL, err := url.Parse(ref)
	if err != nil {
		return ref
	}
	return base.ResolveReference(refURL).String()
}

func relativePath(baseURL, targetURL string) string {
	mu, err1 := url.Parse(baseURL)
	tu, err2 := url.Parse(targetURL)
	if err1 != nil || err2 != nil {
		return path.Base(targetURL)
	}
	mDir := path.Dir(mu.Path)
	tPath := tu.Path
	if strings.HasPrefix(tPath, mDir) {
		return strings.TrimPrefix(strings.TrimPrefix(tPath, mDir), "/")
	}
	return path.Base(tPath)
}

func downloadPlaylistToStore(u, baseURL string, st store.Store, keyPrefix string, visited map[string]bool) ([]string, error) {
	if visited[u] {
		return nil, nil
	}
	visited[u] = true

	content, err := httpclient.Get(u)
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	var keys []string
	key := strings.TrimPrefix(keyPrefix+"/"+relativePath(baseURL, u), "/")
	if err := st.Put(ctx, key, []byte(content)); err != nil {
		return nil, err
	}
	keys = append(keys, key)

	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		full := resolveRelative(u, line)
		switch {
		case strings.HasSuffix(line, ".m3u8"):
			more, err := downloadPlaylistToStore(full, baseURL, st, keyPrefix, visited)
			if err != nil {
				return nil, err
			}
			keys = append(keys, more...)
		case strings.HasSuffix(line, ".ts"):
			data, err := httpclient.DownloadBytes(full, maxSegmentBytes)
			if err != nil {
				return nil, err
			}
			segKey := strings.TrimPrefix(keyPrefix+"/"+relativePath(baseURL, full), "/")
			if err := st.Put(ctx, segKey, data); err != nil {
				return nil, err
			}
			keys = append(keys, segKey)
		}
	}
	return keys, nil
}

// DownloadToStore scrapes a folder listing page (all pagination pages) and
// downloads every HLS video found into st under keyPrefix.
func DownloadToStore(rawURL string, st store.Store, keyPrefix string) ([]string, error) {
	html, err := httpclient.Get(rawURL)
	if err != nil {
		return nil, err
	}
	ids := extractIDs(html)
	for _, purl := range extractPaginationURLs(html) {
		pu, err := url.Parse(purl)
		if err != nil {
			continue
		}
		if !pu.IsAbs() {
			base, err := url.Parse(rawURL)
			if err != nil {
				continue
			}
			pu = base.ResolveReference(pu)
		}
		phtml, err := httpclient.Get(pu.String())
		if err != nil {
			continue
		}
		ids = append(ids, extractIDs(phtml)...)
	}

	seen := map[string]bool{}
	var allKeys []string
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		masterURL, ok := getMasterM3U8(id)
		if !ok {
			continue
		}
		keys, err := downloadPlaylistToStore(masterURL, masterURL, st, keyPrefix+"/"+id, map[string]bool{})
		if err != nil {
			return nil, fmt.Errorf("id %s: %w", id, err)
		}
		fmt.Printf("Downloaded %s -> %s/%s\n", masterURL, keyPrefix, id)
		allKeys = append(allKeys, keys...)
	}
	return allKeys, nil
}

// DownloadFolder is the CLI helper that writes HLS content to a local directory.
func DownloadFolder(rawURL, outDir string) error {
	_, err := DownloadToStore(rawURL, store.NewLocal(outDir), "")
	return err
}
