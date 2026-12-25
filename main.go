package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"

	"vidodi/internal/api"
	"vidodi/internal/hls"
	"vidodi/internal/httpclient"
	"vidodi/internal/pocketbase"
	"vidodi/internal/store"
)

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

func runAPI(outDir string) {
	var st store.Store
	account := os.Getenv("R2_ACCOUNT_ID")
	access := os.Getenv("R2_ACCESS_KEY_ID")
	secret := os.Getenv("R2_SECRET_ACCESS_KEY")
	bucket := os.Getenv("R2_BUCKET")
	if account != "" && access != "" && secret != "" && bucket != "" {
		st = store.NewR2(account, access, secret, bucket)
		log.Println("storage: R2 bucket", bucket)
	} else {
		st = store.NewLocal(outDir)
		log.Println("storage: local", outDir)
	}
	srv := &api.Server{Store: st, PublicURL: os.Getenv("R2_PUBLIC_URL")}
	port := os.Getenv("PORT")
	if port == "" {
		port = "10000"
	}
	log.Printf("vidodi API listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, srv.Handler()))
}

func main() {
	apiMode := flag.Bool("api", false, "run HTTP API server")
	outDir := flag.String("o", "videos", "output directory for folder/HLS downloads (CLI mode)")
	flag.Parse()

	if *apiMode {
		runAPI(*outDir)
		return
	}

	links := flag.Args()
	if len(links) == 0 {
		fmt.Fprintln(os.Stderr, "usage: vidodi [-api] [-o dir] <link> [<link> ...]")
		os.Exit(1)
	}

	for _, arg := range links {
		raw := strings.TrimSpace(arg)
		if !strings.Contains(raw, "://") {
			raw = "https://cdn3.vidoyi.de/" + raw
		}

		finalURL, err := httpclient.ResolveRedirects(raw)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error resolving %s: %v\n", raw, err)
			os.Exit(1)
		}

		if hls.IsFolderURL(finalURL) {
			if err := hls.DownloadFolder(finalURL, *outDir); err != nil {
				fmt.Fprintf(os.Stderr, "error downloading folder %s: %v\n", finalURL, err)
				os.Exit(1)
			}
			fmt.Printf("Folder %s -> %s\n", finalURL, *outDir)
			continue
		}

		visited := map[string]bool{}
		mediaURL, err := pocketbase.ResolveURL(finalURL, visited)
		if err != nil {
			fmt.Fprintf(os.Stderr, "error resolving %s: %v\n", finalURL, err)
			os.Exit(1)
		}
		out := outputBase(mediaURL)
		if err := httpclient.DownloadFile(mediaURL, out); err != nil {
			fmt.Fprintf(os.Stderr, "error downloading %s: %v\n", mediaURL, err)
			os.Exit(1)
		}
		fmt.Printf("Downloaded %s -> %s\n", mediaURL, out)
	}
}
