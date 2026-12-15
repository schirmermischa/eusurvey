"""All-sky background image: a plate-carree RGB map in galactic coordinates (l = 0 in the middle, l increasing to the left,
b = +90 at the top) -> a JPEG of the chosen width for the widget. Needs Pillow."""
import os


def make_background(src, out, width=4096, quality=85):
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(src)
    meta = {k: im.info.get(k) for k in ('Title', 'Author', 'Copyright', 'Source') if im.info.get(k)}
    im = im.convert('RGB')
    if im.width != 2 * im.height:
        raise ValueError('expected a 2:1 all-sky image, got %d x %d' % im.size)
    if width and width < im.width:
        im = im.resize((width, width // 2), Image.LANCZOS)
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    im.save(out, quality=quality, optimize=True, progressive=True)
    return im.size, meta
