# iPhone 5c — party cam 📸

A static photo site styled like the iPhone 5c (iOS 7) Photos app. GitHub is the backend; no build step, no server.

* **Camera Roll grid** – white, 4 across, newest at the bottom, "314 Photos" footer. Loads tiny 360px thumbnails (~15 KB each) — the whole grid is ~5 MB instead of ~100 MB. Thumbnails/photos are cached on the device by a service worker, so repeat visits are instant.
* **Photo viewer** – black background, swipe left/right (the finger drags the photo), pinch + double-tap zoom, tap to hide the bars, pull down to close, and the scrolling thumbnail **scrubber** at the bottom (drag it to fly through photos).
* **Short share links** – the share button gives `https://<site>/s/<photo-id>`: a tiny page with an iMessage/WhatsApp preview that opens that photo. (Native share sheet on iPhone, link copied elsewhere.)
* **Save** – the download button opens the iOS share sheet → *Save Image*.

## Uploading (from your iPhone, on the site)

1. Open the site → **Upload** → enter the admin PIN → pick photos from your camera roll.
2. The phone compresses each one (max 1800px JPEG, ~300–500 KB, plus a thumbnail) and sends everything as **one commit**. They appear in the grid immediately.

First time only: **Admin settings** (bottom of the page) → paste a GitHub fine-grained token with *Contents: read & write* on this repo. It's stored only on that device.

## Deleting (admin only)

**Select** → pick photos → trash → *Delete Photo*, or open a photo and tap the trash icon. Removes the photo, its thumbnail and share page and updates the manifest in one commit. Needs the PIN **and** the token on that device — nobody else can delete anything (GitHub enforces it via the token).

## Photos added another way

Dropping files in the repo root (e.g. GitHub website → *Add file → Upload files*) still works: the `organise photos` Action runs `scripts/build.py`, which compresses them, moves them into `photos/`, and makes the thumbnails, share pages and `photos/photos.json`. You can also run `python3 scripts/build.py` locally (needs Pillow).

## Setup (one time)

Repo **Settings → Pages → Deploy from a branch → `main` / root**, then visit `https://<user>.github.io/<repo>/`.

## Layout

| path | what |
| --- | --- |
| `photos/` | compressed full-size photos + `photos.json` manifest (newest first, with dimensions) |
| `thumbs/` | 360px square thumbnails |
| `s/` | per-photo short-link pages |
| `scripts/build.py` | generates all of the above |
| `sw.js` | offline/device cache |
