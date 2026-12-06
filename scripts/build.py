#!/usr/bin/env python3
"""Keeps the site's derived files in sync with /photos.

  * sweeps loose images dropped in the repo root into photos/ (and compresses them)
  * photos/photos.json  - manifest, newest first: [{"n": name, "w": width, "h": height}, ...]
  * thumbs/<id>.jpg     - 360px square thumbnails (what the grid loads)
  * s/<id>.html         - tiny share page => short link with a photo preview (og:image)

Idempotent: existing thumbs / share pages are never rewritten, and the manifest
keeps its order (new photos go on top). Safe to run on every push.
"""
import json
import os
import sys
from pathlib import Path
from urllib.parse import quote

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
PHOTOS, THUMBS, SHARE = ROOT / "photos", ROOT / "thumbs", ROOT / "s"
MANIFEST = PHOTOS / "photos.json"
EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
SITE = os.environ.get("SITE_URL", "https://mrkritor-ui.github.io/IPHONE5C/").rstrip("/") + "/"
THUMB_PX, THUMB_Q = 360, 72
FULL_MAX, FULL_Q = 1800, 80


def enc(s):  # same unreserved set as JS encodeURIComponent
    return quote(s, safe="!~*'()")


def share_page(pid, name):
    return (
        '<!DOCTYPE html><meta charset="utf-8"><title>iPhone 5c</title>'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta property="og:title" content="iPhone 5c"><meta property="og:type" content="website">'
        f'<meta property="og:image" content="{SITE}photos/{enc(name)}">'
        '<meta name="twitter:card" content="summary_large_image">'
        f'<meta http-equiv="refresh" content="0;url=../#{enc(pid)}">'
        f'<body style="background:#000"><script>location.replace("../#{enc(pid)}")</script>'
    )


def open_upright(path):
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    return im


def sweep_loose():
    """Move loose root images into photos/, compressing anything big."""
    swept = []
    for f in sorted(ROOT.iterdir()):
        if not f.is_file() or f.suffix.lower() not in EXT:
            continue
        stem = f.stem
        dest = PHOTOS / (stem + ".jpg")
        n = 1
        taken = {q.stem for q in PHOTOS.iterdir()}  # ids must be unique regardless of extension
        while dest.stem in taken:
            dest = PHOTOS / f"{stem}-{n}.jpg"
            n += 1
        try:
            im = open_upright(f).convert("RGB")
            im.thumbnail((FULL_MAX, FULL_MAX), Image.LANCZOS)
            im.save(dest, "JPEG", quality=FULL_Q, optimize=True)
        except Exception as e:  # unreadable file: leave it alone
            print(f"skip {f.name}: {e}", file=sys.stderr)
            continue
        f.unlink()
        swept.append(dest.name)
        print(f"swept {f.name} -> photos/{dest.name}")
    return swept


def main():
    for d in (PHOTOS, THUMBS, SHARE):
        d.mkdir(exist_ok=True)

    swept = sweep_loose()

    on_disk = {p.name: p for p in PHOTOS.iterdir() if p.is_file() and p.suffix.lower() in EXT}

    # --- manifest (keep order, drop missing, new on top) -------------------
    old = []
    if MANIFEST.exists():
        try:
            old = json.loads(MANIFEST.read_text("utf-8"))
        except Exception:
            old = []
    entries, seen = [], set()
    for e in old:
        e = {"n": e} if isinstance(e, str) else e
        if e["n"] in on_disk and e["n"] not in seen:
            entries.append({"n": e["n"], "w": e.get("w", 0), "h": e.get("h", 0)})
            seen.add(e["n"])
    fresh = sorted((n for n in on_disk if n not in seen), key=lambda n: on_disk[n].stat().st_mtime, reverse=True)
    entries = [{"n": n, "w": 0, "h": 0} for n in fresh] + entries

    for e in entries:
        pid = Path(e["n"]).stem
        src = on_disk[e["n"]]
        thumb = THUMBS / f"{pid}.jpg"
        need_dims = not (e["w"] and e["h"])
        if need_dims or not thumb.exists():
            try:
                im = open_upright(src).convert("RGB")
            except Exception as ex:
                print(f"skip {src.name}: {ex}", file=sys.stderr)
                continue
            e["w"], e["h"] = im.size
            if not thumb.exists():
                ImageOps.fit(im, (THUMB_PX, THUMB_PX), Image.LANCZOS).save(thumb, "JPEG", quality=THUMB_Q, optimize=True)
        page = SHARE / f"{pid}.html"
        if not page.exists():
            page.write_text(share_page(pid, e["n"]), "utf-8")

    text = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    if not MANIFEST.exists() or MANIFEST.read_text("utf-8") != text:
        MANIFEST.write_text(text, "utf-8")

    # --- orphans (photo was deleted) ----------------------------------------
    ids = {Path(e["n"]).stem for e in entries}
    for d, ext in ((THUMBS, ".jpg"), (SHARE, ".html")):
        for f in d.iterdir():
            if f.is_file() and f.suffix == ext and f.stem not in ids:
                f.unlink()
                print(f"removed orphan {f.relative_to(ROOT)}")

    print(f"{len(entries)} photos, {len(swept)} swept")


if __name__ == "__main__":
    main()
