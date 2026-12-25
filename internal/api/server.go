package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"vidodi/internal/hls"
	"vidodi/internal/httpclient"
	"vidodi/internal/pocketbase"
	"vidodi/internal/store"
)

const maxFileBytes = 256 << 20 // 256 MiB per single video

type Server struct {
	Store     store.Store
	PublicURL string // optional R2 public base URL, e.g. https://pub-xxx.r2.dev
}

type Job struct {
	ID        string   `json:"id"`
	Status    string   `json:"status"` // pending | running | done | error
	URL       string   `json:"url"`
	Files     []string `json:"files,omitempty"`
	URLs      []string `json:"urls,omitempty"`
	Error     string   `json:"error,omitempty"`
	UpdatedAt string   `json:"updated_at"`
}

func newJobID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func outputBase(mediaURL string) string {
	u, err := url.Parse(mediaURL)
	if err != nil {
		return "video.mp4"
	}
	base := path.Base(u.Path)
	if base == "" || base == "/" || base == "." || base == ".." {
		return "video.mp4"
	}
	return base
}

func (s *Server) publicURL(key string) string {
	if s.PublicURL != "" {
		return strings.TrimRight(s.PublicURL, "/") + "/" + key
	}
	return "/f/" + key
}

func (s *Server) saveStatus(job Job) error {
	job.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	data, err := json.MarshalIndent(job, "", "  ")
	if err != nil {
		return err
	}
	return s.Store.Put(context.Background(), "jobs/"+job.ID+"/status.json", data)
}

// Handler returns the HTTP API router.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("/download", s.handleDownload)
	mux.HandleFunc("/jobs/", s.handleJob)
	mux.HandleFunc("/f/", s.handleFile)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"service": "vidodi",
			"usage":   "POST /download {\"url\":\"...\"} -> GET /jobs/<id>",
		})
	})
	return mux
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handleDownload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}
	target := strings.TrimSpace(req.URL)
	if !strings.Contains(target, "://") {
		target = "https://cdn3.vidoyi.de/" + target
	}
	u, err := url.Parse(target)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid url"})
		return
	}

	job := Job{ID: newJobID(), Status: "pending", URL: target}
	if err := s.saveStatus(job); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	go s.runJob(job)
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) handleJob(w http.ResponseWriter, r *http.Request) {
	id, err := store.CleanKey(strings.TrimPrefix(r.URL.Path, "/jobs/"))
	if err != nil || strings.Contains(id, "/") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid job id"})
		return
	}
	data, err := s.Store.Get(r.Context(), "jobs/"+id+"/status.json")
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "job not found"})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleFile(w http.ResponseWriter, r *http.Request) {
	key, err := store.CleanKey(strings.TrimPrefix(r.URL.Path, "/f/"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid key"})
		return
	}
	if s.PublicURL != "" {
		http.Redirect(w, r, s.publicURL(key), http.StatusFound)
		return
	}
	data, err := s.Store.Get(r.Context(), key)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "file not found"})
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) runJob(job Job) {
	defer func() {
		if rec := recover(); rec != nil {
			job.Status = "error"
			job.Error = fmt.Sprintf("panic: %v", rec)
			_ = s.saveStatus(job)
		}
	}()

	job.Status = "running"
	_ = s.saveStatus(job)

	log.Printf("job %s: resolving %s", job.ID, job.URL)
	finalURL, err := httpclient.ResolveRedirects(job.URL)
	if err != nil {
		s.failJob(job, err)
		return
	}

	var keys []string
	prefix := "jobs/" + job.ID + "/files"
	log.Printf("job %s: finalURL %s", job.ID, finalURL)
	if hls.IsFolderURL(finalURL) {
		keys, err = hls.DownloadToStore(finalURL, s.Store, prefix)
	} else {
		var mediaURL string
		mediaURL, err = pocketbase.ResolveURL(finalURL, map[string]bool{})
		log.Printf("job %s: mediaURL %s err=%v", job.ID, mediaURL, err)
		if err == nil {
			var data []byte
			data, err = httpclient.DownloadBytes(mediaURL, maxFileBytes)
			log.Printf("job %s: downloaded %d bytes err=%v", job.ID, len(data), err)
			if err == nil {
				key := prefix + "/" + outputBase(mediaURL)
				err = s.Store.Put(context.Background(), key, data)
				if err == nil {
					keys = []string{key}
				}
			}
		}
	}
	if err != nil {
		s.failJob(job, err)
		return
	}

	job.Status = "done"
	job.Files = keys
	for _, k := range keys {
		job.URLs = append(job.URLs, s.publicURL(k))
	}
	_ = s.saveStatus(job)
}

func (s *Server) failJob(job Job, err error) {
	job.Status = "error"
	job.Error = err.Error()
	_ = s.saveStatus(job)
}
