// The `@` file menu's logic: the token being typed, the folder's files and folders ranked against it, and what goes
// into the box for the one picked.

const LIMIT = 50;

/** The `@` word at the end of `text`: its start and query, or null. `@` starts a word, so an email never opens it. */
export function fileToken(text) {
  const m = /(?:^|\s)@([^\s@"]*)$/.exec(text);
  return m ? { start: text.length - m[1].length - 1, query: m[1] } : null;
}

/**
 * A lister's output (one path per line, relative to the folder) as the menu's entries: the files, and every folder
 * above them with a trailing "/", each once.
 */
export function parseFiles(stdout) {
  const files = stdout.split("\n").map(l => l.replace(/^\.\//, "").trim()).filter(Boolean);
  const dirs = new Set();
  for (const f of files) for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i + 1));
  return [...dirs, ...new Set(files)].map(path => {
    const bare = path.endsWith("/") ? path.slice(0, -1) : path;
    return { path, name: bare.slice(bare.lastIndexOf("/") + 1).toLowerCase(), lower: path.toLowerCase(), dir: path.endsWith("/") };
  });
}

/** Whether every character of `q` is in `s`, in order. */
function subsequence(q, s) {
  let i = 0;
  for (let k = 0; k < s.length && i < q.length; k++) if (s[k] === q[i]) i++;
  return i === q.length;
}

/**
 * The entries matching `query`, best first: names starting with it, names containing it, paths containing it, then
 * paths holding its letters in order; shorter paths first within each. A query with a "/" puts what's under that
 * path first. With nothing typed, the top level.
 */
export function matchFiles(entries, query) {
  const q = query.toLowerCase();
  if (!q) return entries.filter(e => !e.path.slice(0, -1).includes("/")).sort((a, b) => a.path.localeCompare(b.path)).slice(0, LIMIT);
  const out = [];
  const nested = q.includes("/");
  for (const e of entries) {
    if (e.lower === q) continue;
    const rank = nested && e.lower.startsWith(q) ? 0 : e.name.startsWith(q) ? 0 : e.name.includes(q) ? 1 : e.lower.includes(q) ? 2 : subsequence(q, e.lower) ? 3 : -1;
    if (rank >= 0) out.push([rank, e]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1].path.length - b[1].path.length || a[1].path.localeCompare(b[1].path))
    .slice(0, LIMIT).map(([, e]) => e);
}

/** How the harness takes a path: `@path` (`@"path"` with spaces) for a mention, else the bare path. */
export function fileRef(style, path) {
  if (style !== "mention") return path;
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/**
 * The text with the token replaced by the picked entry. A folder keeps the menu open (no space after it) so the next
 * level can be picked; a file ends the word.
 */
export function withFile(text, token, style, entry) {
  return `${text.slice(0, token.start)}${fileRef(style, entry.path)}${entry.dir && !/\s/.test(entry.path) ? "" : " "}`;
}

/**
 * The message as sent, ending in a space when its last word is an `@` mention: the agent's own box would otherwise
 * open its file menu on it, and that menu would take the Enter.
 */
export function closeMention(style, text) {
  return style === "mention" && /(?:^|\s)@\S+$/.test(text) ? `${text} ` : text;
}

/** Lists the folder's files: git's tracked and unignored ones in a repo, else rg's, else find's; at most 20000. */
export const LIST_SCRIPT = [
  "if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git ls-files -co --exclude-standard",
  "elif command -v rg >/dev/null 2>&1; then rg --files",
  "else find . -type f -not -path '*/.*' -not -path '*/node_modules/*'",
  "fi 2>/dev/null | head -n 20000",
].join("\n");
