"""Export the selected Atrium artwork for the web and the Android wrapper."""

from io import BytesIO
from pathlib import Path
import base64
import struct

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
ANDROID_RES = ROOT / "mobile/android/app/src/main/res"
MIDNIGHT = "#11131f"
MASTER = Image.open(ROOT / "docs/brand/atrium-icon-master.png").convert("RGB")


def crop_center(image, fraction):
    inset = round(image.width * (1 - fraction) / 2)
    return image.crop((inset, inset, image.width - inset, image.height - inset))


def save_png(image, path):
    image.save(path, optimize=True)


def resize(image, size):
    return image.resize((size, size), Image.Resampling.LANCZOS)


def rounded(image, radius):
    mask = Image.new("L", image.size)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, image.width - 1, image.height - 1), radius=radius, fill=255
    )
    result = image.copy()
    result.putalpha(mask)
    return result


def save_svg(path, artwork):
    png = BytesIO()
    artwork.save(png, format="PNG", optimize=True)
    data = base64.b64encode(png.getvalue()).decode("ascii")
    size = artwork.width
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" role="img" aria-label="Atrium">'
        f'<image width="{size}" height="{size}" href="data:image/png;base64,{data}"/></svg>\n'
    )


def save_favicon(tile):
    sizes = (16, 32, 48)
    header = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
    offset = 6 + 16 * len(sizes)
    frames = []
    for size in sizes:
        png = BytesIO()
        resize(tile, size).save(png, format="PNG", optimize=True)
        payload = png.getvalue()
        header.extend(struct.pack("<BBBBHHII", size, size, 0, 0, 1, 32, len(payload), offset))
        frames.append(payload)
        offset += len(payload)
    (FRONTEND / "favicon.ico").write_bytes(bytes(header) + b"".join(frames))


def build():
    # At tab size the artwork needs less of the square's original padding.
    favicon = rounded(crop_center(MASTER, .76), 190)
    site_tile = crop_center(MASTER, .90)
    save_png(resize(site_tile, 256), FRONTEND / "img/atrium-logo.png")
    save_png(resize(favicon, 32), FRONTEND / "icons/favicon-32.png")
    save_favicon(favicon)

    # Install artwork stays square. The OS applies its own rounded or circular mask.
    save_png(resize(site_tile, 180), FRONTEND / "icons/apple-touch-icon.png")
    for size in (192, 512):
        save_png(resize(site_tile, size), FRONTEND / f"icons/pwa-{size}.png")
        save_png(resize(MASTER, size), FRONTEND / f"icons/maskable-{size}.png")

    save_svg(FRONTEND / "favicon.svg", resize(favicon, 128))
    for alias, artwork in {
        "img/logo.svg": "img/atrium-logo.png",
        "icons/app-icon.svg": "icons/pwa-512.png",
        "icons/maskable-icon.svg": "icons/maskable-512.png",
    }.items():
        save_svg(FRONTEND / alias, Image.open(FRONTEND / artwork))

    save_png(resize(site_tile, 128), ROOT / "mobile/www/icon.png")
    for density, launcher_size in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        target = ANDROID_RES / f"mipmap-{density}"
        save_png(resize(rounded(site_tile, site_tile.width // 5), launcher_size), target / "ic_launcher.png")
        save_png(resize(rounded(MASTER, MASTER.width // 2), launcher_size), target / "ic_launcher_round.png")

        # A 108dp adaptive layer displays its central 72dp within the launcher mask.
        # Keep pixels outside the centered tile transparent.
        foreground_size = launcher_size * 9 // 4
        foreground = Image.new("RGBA", (foreground_size, foreground_size))
        tile_size = round(foreground_size * 2 / 3)
        tile = resize(rounded(MASTER, MASTER.width // 2), tile_size)
        offset = (foreground_size - tile_size) // 2
        foreground.paste(tile, (offset, offset))
        save_png(foreground, target / "ic_launcher_foreground.png")

    for path in ANDROID_RES.glob("drawable*/splash.png"):
        with Image.open(path) as old_splash:
            width, height = old_splash.size
        splash = Image.new("RGB", (width, height), MIDNIGHT)
        logo_size = round(min(width, height) * .26)
        logo = resize(rounded(site_tile, site_tile.width // 4), logo_size)
        splash.paste(logo, ((width - logo_size) // 2, (height - logo_size) // 2), logo)
        save_png(splash, path)


if __name__ == "__main__":
    build()
