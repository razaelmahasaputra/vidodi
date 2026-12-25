// Small POSIX path helpers that work in Node and in Cloudflare Workers.

// normalizePosix is like path.posix.normalize.
export function normalizePosix(p: string): string {
  const isAbs = p.startsWith("/");
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      const last = parts[parts.length - 1];
      if (parts.length > 0 && last !== "..") {
        parts.pop();
      } else if (!isAbs) {
        parts.push("..");
      }
    } else {
      parts.push(seg);
    }
  }
  if (isAbs) {
    return "/" + parts.join("/");
  }
  return parts.length > 0 ? parts.join("/") : ".";
}

// posixBase is like path.posix.basename / Go path.Base.
export function posixBase(p: string): string {
  if (p === "") {
    return ".";
  }
  const s = p.replace(/\/+$/, "");
  if (s === "") {
    return "/";
  }
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}

// posixDir is like path.posix.dirname / Go path.Dir.
export function posixDir(p: string): string {
  if (p === "") {
    return ".";
  }
  const s = p.replace(/\/+$/, "");
  if (s === "") {
    return "/";
  }
  const i = s.lastIndexOf("/");
  if (i < 0) {
    return ".";
  }
  const d = s.slice(0, i).replace(/\/+$/, "");
  return d === "" ? "/" : d;
}
