"""Generate bounded stills from local model art. Do not read model weights."""

from functools import lru_cache
from hashlib import sha256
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


def artwork(model):
    """Stable opaque keys scoped to the enumerated companions, never a client path."""
    extensions = PICTURES + VIDEOS
    for path in chain(companions(model, extensions), samples(model, extensions)):
        name = path.relative_to(model.parent).as_posix()
        key = sha256(name.encode("utf-8")).hexdigest()[:32]
        yield path, dict(id=key, name=name, video=path.suffix.lower() in VIDEOS)


def selected_artwork(model, key):
    if not isinstance(key, str) or len(key) != 32:
        raise ValueError("无效的预览编号。")
    for path, item in artwork(model):
        if item["id"] == key:
            return path
    raise FileNotFoundError


def thumbnail(model, edge, cover=None):
    if cover:
        try:
            path = selected_artwork(model, cover)
            data = _still(path, stamp(path), edge)
            if data:
                return data
        except FileNotFoundError:
            pass  # A removed cover falls back to automatic selection.
    for path in chain(companions(model, PICTURES + VIDEOS), samples(model, PICTURES + VIDEOS)):
        data = _still(path, stamp(path), edge)
        if data:
            return data
    return None
