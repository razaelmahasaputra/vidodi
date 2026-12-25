package pocketbase

import (
	"fmt"
	"net/url"
	"path"
	"strings"

	"vidodi/internal/httpclient"
)

const (
	PlatformBase = "https://buaya.me/hcgi/platform"
	AVBase       = "https://buaya.me/hcgi/api/av"
)

// ShortlinkHosts are the domains that serve shortlink slugs via the SPA.
var ShortlinkHosts = map[string]bool{
	"cdn3.vidoyi.de":  true,
	"cdn2.vidoyi.de":  true,
	"cdn3.videyll.de": true,
	"cdn2.videyll.de": true,
	"cdn4.videyll.de": true,
	"cdn5.videyll.de": true,
}

type Shortlink struct {
	ID          string `json:"id"`
	Slug        string `json:"slug"`
	LinkType    string `json:"link_type"`
	OriginalURL string `json:"original_url"`
	Video       string `json:"video"`
}

type VideoRecord struct {
	ID           string `json:"id"`
	CollectionID string `json:"collectionId"`
	File         string `json:"file"`
	SourceURL    string `json:"source_url"`
	Filename     string `json:"filename"`
}

type AVItem struct {
	ID string `json:"id"`
}

type AVList struct {
	Items []AVItem `json:"items"`
}

func GetShortlink(host, slug string) (*Shortlink, error) {
	params := url.Values{}
	params.Set("filter", fmt.Sprintf("slug=\"%s\"", slug))
	params.Set("skipTotal", "1")
	params.Set("perPage", "1")
	u := fmt.Sprintf("https://%s/hcgi/platform/api/collections/shortlinks/records?%s", host, params.Encode())
	var res struct {
		Items []Shortlink `json:"items"`
	}
	if err := httpclient.GetJSON(u, &res); err != nil {
		return nil, err
	}
	if len(res.Items) == 0 {
		return nil, fmt.Errorf("shortlink %s not found", slug)
	}
	return &res.Items[0], nil
}

func GetVideoRecord(id string) (*VideoRecord, error) {
	u := fmt.Sprintf("%s/api/collections/videos/records/%s", PlatformBase, id)
	var v VideoRecord
	if err := httpclient.GetJSON(u, &v); err != nil {
		return nil, err
	}
	return &v, nil
}

func VideoFileURL(v *VideoRecord) (string, error) {
	if v.SourceURL != "" {
		return v.SourceURL, nil
	}
	if v.File == "" || v.ID == "" || v.CollectionID == "" {
		return "", fmt.Errorf("video record has no source_url or file")
	}
	return fmt.Sprintf("%s/api/files/%s/%s/%s", PlatformBase, v.CollectionID, v.ID, v.File), nil
}

func ExtractVideoID(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) >= 2 && parts[0] == "video" && parts[1] != "" {
		return parts[1]
	}
	return ""
}

// ResolveListing returns the first video from an /av/<handle> listing.
func ResolveListing(handle string) (string, error) {
	u := fmt.Sprintf("%s/%s?page=1&perPage=1&sort=latest", AVBase, handle)
	var list AVList
	if err := httpclient.GetJSON(u, &list); err != nil {
		return "", err
	}
	if len(list.Items) == 0 {
		return "", fmt.Errorf("no videos found for handle %s", handle)
	}
	v, err := GetVideoRecord(list.Items[0].ID)
	if err != nil {
		return "", err
	}
	return VideoFileURL(v)
}

// ResolveURL resolves a shortlink, video page, listing, or direct media URL
// down to the final media URL.
func ResolveURL(raw string, visited map[string]bool) (string, error) {
	if visited[raw] {
		return "", fmt.Errorf("cycle detected at %s", raw)
	}
	visited[raw] = true

	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	host := u.Hostname()
	if ShortlinkHosts[host] {
		slug := path.Base(u.Path)
		if slug == "" || slug == "/" || slug == "." || slug == ".." {
			return "", fmt.Errorf("cannot extract slug from %s", raw)
		}
		sl, err := GetShortlink(host, slug)
		if err == nil {
			if sl.LinkType == "video" {
				vid := sl.Video
				if vid == "" {
					vid = ExtractVideoID(sl.OriginalURL)
				}
				if vid != "" {
					v, err := GetVideoRecord(vid)
					if err != nil {
						return "", err
					}
					return VideoFileURL(v)
				}
			}
			if sl.OriginalURL != "" {
				return ResolveURL(sl.OriginalURL, visited)
			}
		}
	}
	if vid := ExtractVideoID(u.String()); vid != "" {
		v, err := GetVideoRecord(vid)
		if err != nil {
			return "", err
		}
		return VideoFileURL(v)
	}
	if strings.Contains(u.Path, "/av/") {
		parts := strings.Split(strings.Trim(u.Path, "/"), "/")
		for i, p := range parts {
			if p == "av" && i+1 < len(parts) {
				return ResolveListing(parts[i+1])
			}
		}
	}
	return raw, nil
}
