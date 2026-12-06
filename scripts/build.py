#!/usr/bin/env python3
"""Keeps the site's derived files in sync with /photos.

  * sweeps loose images dropped in the repo root into photos/ (and compresses them)
  * photos/photos.json  - manifest, newest first: [{"n": name, "w": width, "h": height}, ...]
  * photos/hashes.json  - {id: 256-bit "looks-like" fingerprint}; used to refuse duplicate uploads
  * thumbs/<id>.jpg     - 360px square thumbnails (what the grid loads)
  * s/<id>.html         - tiny share page => short link with a photo preview (og:image)

Idempotent: existing thumbs / share pages are never rewritten, and the manifest
keeps its order (new photos go on top). Safe to run on every push.
"""
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
PHOTOS, THUMBS, SHARE = ROOT / "photos", ROOT / "thumbs", ROOT / "s"
MANIFEST = PHOTOS / "photos.json"
HASHES = PHOTOS / "hashes.json"
DUP_CANDIDATE_BITS = 24     # fingerprint distance below which two photos are *candidates* for being the same picture
DUP_PIXEL_MAD = 0.03        # ...and they are only called duplicates if their pixels agree this closely (same photo ~0.015, burst shots >= 0.06)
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


def dhash(im):
    """256-bit difference hash. MUST match dhash() in app.js.
    luma -> area-average to 17x16 -> bit = (left - right) > 1 for each of the 16x16 neighbour pairs."""
    g = im.convert("L").resize((17, 16), Image.BOX)
    px = list(g.get_flattened_data()) if hasattr(g, "get_flattened_data") else list(g.getdata())
    bits = 0
    for y in range(16):
        for x in range(16):
            bits = (bits << 1) | (1 if px[y * 17 + x] - px[y * 17 + x + 1] > 1 else 0)
    return f"{bits:064x}"


def dist(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def sig(im):
    """32x32 zero-mean/unit-variance luma of the centre square: a pixel-level 'is this the same picture' check."""
    sq = ImageOps.fit(im.convert("RGB"), (THUMB_PX, THUMB_PX), Image.LANCZOS).convert("L").resize((32, 32), Image.BOX)
    v = [float(p) for p in sq.get_flattened_data()] if hasattr(sq, "get_flattened_data") else [float(p) for p in sq.getdata()]
    m = sum(v) / len(v)
    sd = (sum((x - m) ** 2 for x in v) / len(v)) ** 0.5 or 1.0
    return [(x - m) / sd for x in v]


def sig_dist(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def title_key(name):
    """The basic duplicate rule (same as titleKey() in app.js): extension and a ' (1)' / ' copy' tail are ignored."""
    t = re.sub(r"\.[^.]+$", "", name)
    return re.sub(r"\s*(\(\d+\)|copy( \d+)?)\s*$", "", t, flags=re.I).strip().lower()


def is_camera_title(t):  # IMG_0748-style only; 'FullSizeRender' / 'image' are shared by many different photos
    return re.search(r"\d{4}", t) is not None


def library_titles(ids):
    out = set()
    for i in ids:
        t = title_key(i)
        out.add(t)
        out.add(re.sub(r"-[a-z0-9]{4}$", "", t))
    return out


def find_dup(h, im, hashes):
    """id of a photo already in the library that is the same picture as `im`, else None."""
    mine = None
    for pid, oh in hashes.items():
        if dist(h, oh) > DUP_CANDIDATE_BITS:
            continue
        thumb = THUMBS / f"{pid}.jpg"
        if not thumb.exists():
            if dist(h, oh) <= 3:
                return pid
            continue
        if mine is None:
            mine = sig(im)
        if sig_dist(mine, sig(Image.open(thumb))) <= DUP_PIXEL_MAD:
            return pid
    return None


def open_upright(path):
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    return im


def sweep_loose(hashes):
    """Move loose root images into photos/, compressing anything big. A photo that is already in the
    library (same picture, any size/name) is ignored and deleted instead of being added again."""
    swept = []
    titles = library_titles([q.stem for q in PHOTOS.iterdir()] + list(hashes))
    for f in sorted(ROOT.iterdir()):
        if not f.is_file() or f.suffix.lower() not in EXT:
            continue
        stem = f.stem
        key = title_key(f.name)
        if is_camera_title(key) and key in titles:  # same title = a copy: no go
            f.unlink()
            print(f"duplicate ignored: {f.name} has the same title as a photo already in the library")
            continue
        try:
            im = open_upright(f).convert("RGB")
        except Exception as e:  # unreadable file: leave it alone
            print(f"skip {f.name}: {e}", file=sys.stderr)
            continue
        h = dhash(im)
        twin = find_dup(h, im, hashes)
        if twin:
            f.unlink()
            print(f"duplicate ignored: {f.name} is already in the library as {twin}")
            continue
        dest = PHOTOS / (stem + ".jpg")
        n = 1
        taken = {q.stem for q in PHOTOS.iterdir()}  # ids must be unique regardless of extension
        while dest.stem in taken:
            dest = PHOTOS / f"{stem}-{n}.jpg"
            n += 1
        im.thumbnail((FULL_MAX, FULL_MAX), Image.LANCZOS)
        im.save(dest, "JPEG", quality=FULL_Q, optimize=True)
        f.unlink()
        hashes[dest.stem] = dhash(im)
        if is_camera_title(key):
            titles.add(key)
        swept.append(dest.name)
        print(f"swept {f.name} -> photos/{dest.name}")
    return swept


def main():
    for d in (PHOTOS, THUMBS, SHARE):
        d.mkdir(exist_ok=True)

    hashes = {}
    if HASHES.exists():
        try:
            hashes = json.loads(HASHES.read_text("utf-8"))
        except Exception:
            hashes = {}
    swept = sweep_loose(hashes)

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
            if pid not in hashes:
                hashes[pid] = dhash(im)
            if not thumb.exists():
                ImageOps.fit(im, (THUMB_PX, THUMB_PX), Image.LANCZOS).save(thumb, "JPEG", quality=THUMB_Q, optimize=True)
        if pid not in hashes:
            try:
                hashes[pid] = dhash(open_upright(src))
            except Exception as ex:
                print(f"no hash for {src.name}: {ex}", file=sys.stderr)
        page = SHARE / f"{pid}.html"
        if not page.exists():
            page.write_text(share_page(pid, e["n"]), "utf-8")

    text = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    if not MANIFEST.exists() or MANIFEST.read_text("utf-8") != text:
        MANIFEST.write_text(text, "utf-8")

    # --- orphans (photo was deleted) ----------------------------------------
    ids = {Path(e["n"]).stem for e in entries}
    hashes = {k: v for k, v in hashes.items() if k in ids}
    htext = json.dumps(hashes, sort_keys=True, separators=(",", ":"))
    if not HASHES.exists() or HASHES.read_text("utf-8") != htext:
        HASHES.write_text(htext, "utf-8")
    for d, ext in ((THUMBS, ".jpg"), (SHARE, ".html")):
        for f in d.iterdir():
            if f.is_file() and f.suffix == ext and f.stem not in ids:
                f.unlink()
                print(f"removed orphan {f.relative_to(ROOT)}")

    print(f"{len(entries)} photos, {len(swept)} swept")


if __name__ == "__main__":
    main()
