# iPhone 5c — party cam 📸

A static photo site styled like the iPhone 5c (iOS 7) Photos app. GitHub is the backend; no build step, no server.

* **Camera Roll grid** – white, 4 across, newest at the bottom, "360 Photos" footer. Loads tiny 360px thumbnails (~15 KB each) — the whole grid is ~5 MB instead of ~100 MB. Photos are cached on the device by a service worker, so repeat visits are instant.
* **Pinch the grid** to see more / fewer photos (2 → 12 across). The page itself never zooms. On a computer: `+` / `-` or ctrl+scroll.
* **Fast scroll** – drag the handle on the right edge, or tap **Latest** to jump to the newest photos.
* **Photo viewer** – black background, swipe left/right (the photo follows your finger), pinch / double-tap zoom with elastic edges and momentum, tap to hide the bars, pull down to close, and the scrolling thumbnail **scrubber** at the bottom (drag it to fly through photos).
* **Select (anyone)** – tap photos, or **drag across them** to select a range; **Select All**; then **Save** → iPhone share sheet ("Save N Images") or a single `.zip` on a computer.
* **Short share links** – the share button gives `https://<site>/s/<photo-id>`: a tiny page with an iMessage/WhatsApp preview that opens that photo.

## Uploading (from your iPhone, on the site)

1. Open the site → **Upload** → enter the admin PIN → pick photos from your camera roll.
2. The phone compresses each one (max 1800px JPEG, ~300–500 KB, plus a thumbnail) and sends everything as **one commit**. They appear in the grid immediately.

First time only: **Admin settings** (bottom of the page) → paste a GitHub fine-grained token with *Contents: read & write* on this repo. It's stored only on that device.

### Duplicates are ignored
**Same title = a copy = no go.** A photo whose title matches one already in the Camera Roll is skipped, and you're told which. `IMG_0748.HEIC`, `IMG_0748.jpg` and `IMG_0748 (1).jpg` (what a browser calls a second download) all count as the same title; our own `-ab12` id suffix is ignored too. Only camera-style titles (with a 4-digit number, like `IMG_0748`) are matched this way: generic names such as `FullSizeRender` are shared by many different photos.

As a backup, every photo also has a "looks-like" fingerprint (`photos/hashes.json`), so the same picture under a *different* name (re-saved, resized, renamed) is skipped too. Genuinely different shots, even near-identical burst photos, are kept. Same rules for photos dropped in via the GitHub website. Delete a photo and you can upload it again.

## Deleting (admin only)

Unlock admin first (**Upload** or **Admin settings** → PIN). Then **Select** → pick photos → the trash icon appears (admin only) → *Delete Photo*, or open a photo and tap the trash icon. Removes the photo, its thumbnail and share page and updates the manifest in one commit. Needs the PIN **and** the token on that device — nobody else can delete anything (GitHub enforces it via the token).

## If the page looks out of date
GitHub Pages can take a minute or two to publish a change. Deleted photos stay hidden on the device that deleted them, admin devices read the list straight from GitHub, and the page refreshes itself when you return to it. For a full reset tap **Refresh** at the bottom (clears the on-device cache and reloads).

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
