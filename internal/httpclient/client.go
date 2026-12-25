package httpclient

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

const UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36"

var (
	metaRefreshRe = regexp.MustCompile(`<meta http-equiv="refresh" content="[^"]*url=([^">]+)"`)
	jsReplaceRe   = regexp.MustCompile(`location\.replace\(\s*["']([^"']+)["']\s*\)`)
	jsLocationRe  = regexp.MustCompile(`(?:location\.href|window\.location)\s*=\s*["']([^"']+)["']`)
)

func newClient(timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout}
}

func newDownloadClient() *http.Client {
	return &http.Client{Timeout: 10 * time.Minute}
}

// Get fetches a URL and returns its body as a string.
func Get(rawURL string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", UserAgent)
	resp, err := newClient(30 * time.Second).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("GET %s: status %d", rawURL, resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	return string(body), nil
}

// GetJSON fetches a URL and decodes the JSON response into v.
func GetJSON(rawURL string, v interface{}) error {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", UserAgent)
	resp, err := newClient(30 * time.Second).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: status %d", rawURL, resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}

// ResolveRedirects follows HTTP redirects plus HTML meta-refresh and JS
// location redirects used by proxy domains.
func ResolveRedirects(rawURL string) (string, error) {
	current := rawURL
	for i := 0; i < 5; i++ {
		html, err := Get(current)
		if err != nil {
			return "", err
		}
		if m := metaRefreshRe.FindStringSubmatch(html); m != nil {
			current = m[1]
			continue
		}
		if m := jsReplaceRe.FindStringSubmatch(html); m != nil {
			current = m[1]
			continue
		}
		if m := jsLocationRe.FindStringSubmatch(html); m != nil {
			current = m[1]
			continue
		}
		return current, nil
	}
	return "", fmt.Errorf("too many redirects")
}

// DownloadFile downloads a media URL to outPath. It refuses HTML responses.
func DownloadFile(rawURL string, outPath string) error {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", UserAgent)
	resp, err := newDownloadClient().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: status %d", rawURL, resp.StatusCode)
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		return fmt.Errorf("URL %s returned HTML, not a media file", rawURL)
	}
	f, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.Copy(f, resp.Body)
	return err
}

// DownloadBytes fetches a media URL into memory, refusing HTML responses.
// maxBytes <= 0 means no explicit limit (caller should still be mindful of memory).
func DownloadBytes(rawURL string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", UserAgent)
	resp, err := newDownloadClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GET %s: status %d", rawURL, resp.StatusCode)
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		return nil, fmt.Errorf("URL %s returned HTML, not a media file", rawURL)
	}
	var r io.Reader = resp.Body
	if maxBytes > 0 {
		r = io.LimitReader(resp.Body, maxBytes+1)
	}
	data, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	if maxBytes > 0 && int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("URL %s exceeds max size %d bytes", rawURL, maxBytes)
	}
	return data, nil
}
