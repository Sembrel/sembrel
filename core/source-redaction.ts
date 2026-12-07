/** Redactions shared by source excerpts and quoted expressions in published analysis. */
export function redactSource(text: string) {
  return text
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g, match => match.split("\n").map(() => "[redacted private key]").join("\n"))
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{24,}|github_pat_[A-Za-z0-9_]{24,}|AKIA[A-Z0-9]{16}|sembrel_[A-Za-z0-9_-]{36,})\b/g, "[redacted credential]")
    .replace(/((?:api[_-]?key|client[_-]?secret|password|access[_-]?token)\s*[:=]\s*)(["'\x60])[^"'\r\n\x60]+\2/gi, "$1[redacted credential]");
}
