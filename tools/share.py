"""Makes the link preview picture (assets/share-home.jpg) from the current home page picture.

  python tools/share.py id      prints a short ID for the current home page picture
  python tools/share.py make    makes the picture and prints the same ID

Needs Pillow for "make". Nothing secret is used: it reads the same public data the site does.
"""
import hashlib, io, json, pathlib, re, sys, urllib.parse, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "share-home.jpg"
SIZE = (1200, 630)
MOST = 5_000_000  # uploads are capped at 3 MB


def get(url, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": "clash-classic-share", **(headers or {})})
    with urllib.request.urlopen(req, timeout=20) as res:
        data = res.read(MOST + 1)
    if len(data) > MOST:
        raise ValueError("That picture is too big.")
    return data


def source():
    """The home page picture's bytes, and whether an admin uploaded it."""
    cfg = (ROOT / "config.js").read_text(encoding="utf-8")
    base = re.search(r'supabaseUrl:\s*"(https://[^"]+)"', cfg)[1].rstrip("/")
    key = re.search(r'supabaseKey:\s*"([^"]+)"', cfg)[1]
    query = urllib.parse.urlencode({"select": "url", "event_code": "eq.#home", "team": "eq."})
    rows = json.loads(get(f"{base}/rest/v1/site_art?{query}", {"apikey": key}))
    if not rows:
        return (ROOT / "assets" / "splash.webp").read_bytes(), False
    url = rows[0]["url"]
    if not url.startswith(f"{base}/storage/v1/object/public/site-pictures/"):
        raise ValueError("The home page picture isn't in the site's own storage.")
    return get(url), True


def draw(data, uploaded):
    from PIL import Image, ImageOps
    im = Image.open(io.BytesIO(data), formats=["WEBP", "PNG", "JPEG"]).convert("RGBA")
    flat = Image.new("RGBA", im.size, "white")
    flat.alpha_composite(im)
    # The original artwork has its logo near the bottom, so trim that one mostly off the sky.
    middle = (0.5, 0.5 if uploaded else 0.9)
    ImageOps.fit(flat.convert("RGB"), SIZE, Image.LANCZOS, centering=middle).save(OUT, quality=90, optimize=True)


def main():
    data, uploaded = source()
    if sys.argv[1:] == ["make"]:
        try:
            draw(data, uploaded)
        except Exception as e:  # keep the saved picture rather than stop the site publishing
            print(f"::warning::Couldn't make the link preview picture, so the saved one was used: {e}", file=sys.stderr)
    print(hashlib.sha256(data).hexdigest()[:8])


main()
