"""Generate bounded stills from local model art. Do not read model weights."""

from functools import lru_cache
from io import BytesIO
from itertools import chain

from PIL import Image, ImageOps, UnidentifiedImageError

from .model_catalog import PICTURES, VIDEOS, companions, samples, stamp


@lru_cache(maxsize=192)
def _still(path, version, edge):
    if not version:
        return None
    try:
        if path.suffix.lower() in VIDEOS:
            image = _first_frame(path, edge)
            if image is None:
                return None
        else:
            with Image.open(path) as source:
                source.thumbnail((edge, edge))
                image = ImageOps.exif_transpose(source).convert("RGB")
        out = BytesIO()
        image.save(out, format="JPEG", quality=86)
        return out.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return None


def _first_frame(path, edge):
    try:
        import av
    except ImportError:
        return None
    # Only open the known video container. Do not follow playlists or external URLs.
    container_format = "matroska" if path.suffix.lower() in (".webm", ".mkv") else "mov"
    try:
        with path.open("rb") as stream, av.open(stream, format=container_format) as container:
            if not container.streams.video:
                return None
            frame = next(container.decode(video=0), None)
            if frame is None:
                return None
            scale = min(1, edge / max(frame.width, frame.height))
            return frame.to_image(width=max(1, round(frame.width * scale)),
                                  height=max(1, round(frame.height * scale)))
    except av.FFmpegError:
        return None


def thumbnail(model, edge):
    for path in chain(companions(model, PICTURES + VIDEOS), samples(model, PICTURES)):
        data = _still(path, stamp(path), edge)
        if data:
            return data
    return None
