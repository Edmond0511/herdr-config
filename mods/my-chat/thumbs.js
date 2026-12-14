import { exec, appHome } from "herdr";
import { hash } from "./hash.js";
import { onWindows, pruneOld } from "./platform.js";

/**
 * Thumbnails of the images an agent viewed (a Read of a .png/.jpg, Codex's view_image), for the tool group's strip.
 * `image()` only draws files under the app's folder, so each is copied in as a small JPEG: `sips -Z 960` on macOS (sharp enough for the hover preview), a
 * plain copy elsewhere. Local terminals only (a remote agent's images are on its machine); Windows shows none.
 *
 * Runs `sh` with `sips` (or `cp`) once per image; kept in cache/agent-chat/viewed, pruned after a day unused.
 */

const DIR = "cache/agent-chat/viewed";
const KEPT = 400;
const entries = new Map();   // path -> { state: "queued" | "ready" | "missing", rel }
const queue = [];
let pruned = false;

const MAKE = String.raw`
src=$1 dir=$2 base=$3
[ -f "$src" ] || exit 3
mkdir -p "$dir" || exit 1
if command -v sips >/dev/null 2>&1; then
  if sips -s format jpeg -s formatOptions 82 -Z 960 "$src" --out "$dir/$base.jpg" >/dev/null 2>&1; then
    wh=$(sips -g pixelWidth -g pixelHeight "$dir/$base.jpg" 2>/dev/null | awk '/pixelWidth/{w=$2} /pixelHeight/{h=$2} END{print w, h}')
    printf '%s %s\n' "$base.jpg" "$wh"; exit 0
  fi
fi
ext=$(printf '%s' "$src" | sed -n 's/.*\.\([A-Za-z0-9]*\)$/\1/p' | tr 'A-Z' 'a-z')
cp -- "$src" "$dir/$base.$ext" && printf '%s\n' "$base.$ext"
`;

/** The thumbnail for an image path: queued the first time it's asked for. Null for remote or Windows. */
export function thumbFor(path, machine) {
  if (!path || machine || onWindows()) return null;
  let e = entries.get(path);
  if (!e) {
    e = { state: "queued", rel: null, w: 0, h: 0 };
    entries.set(path, e);
    queue.push(path);
    while (entries.size > KEPT) entries.delete(entries.keys().next().value);
  }
  return e;
}

export function hasQueuedThumbs() { return queue.length > 0; }

/** Makes the queued thumbnails, a few at a time; true when any changed. */
export async function makeQueuedThumbs() {
  const dir = `${appHome()}/${DIR}`;
  if (!pruned) { pruned = true; pruneOld(dir); }
  const batch = queue.splice(0, 6);
  for (const path of batch) {
    const e = entries.get(path);
    if (!e) continue;
    const r = await exec("sh", ["-c", MAKE, "sh", path, dir, hash(path)], { timeout: 20000 }).catch(() => null);
    const [name, w, h] = r?.code === 0 ? r.stdout.trim().split(/\s+/) : [];
    if (name) { e.state = "ready"; e.rel = `${DIR}/${name}`; e.w = Number(w) || 0; e.h = Number(h) || 0; } else e.state = "missing";
  }
  return batch.length > 0;
}

/** A row's thumbnails' states, for its height key. */
export function thumbsKey(calls, machine) {
  return (calls ?? []).filter(c => c.k === "image" && c.p).map(c => thumbFor(c.p, machine)?.state?.[0] ?? "-").join("");
}
