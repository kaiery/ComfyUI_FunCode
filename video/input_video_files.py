"""Video-only operations under ComfyUI/input. Reuse the image gallery's path guards."""

import datetime
import json
import os
import re
import uuid
from io import BytesIO
from itertools import islice

import av

from ..image.input_image_files import (
    ImageFileError as VideoFileError,
    _input_path,
    _move_without_overwrite,
    _plain_child,
    _trash_root,
    _validate_component,
)


VIDEO_EXTENSIONS = {
    ".mp4", ".webm", ".mkv", ".mov", ".m4v", ".avi", ".mpeg", ".mpg",
    ".wmv", ".flv", ".ogv", ".mts", ".m2ts", ".3gp",
}


def _video_name(name):
    _validate_component(name)
    stem, suffix = os.path.splitext(name)
    if not stem.strip() or suffix.lower() not in VIDEO_EXTENSIONS:
        raise VideoFileError("A supported video extension is required.")
    return name


def input_video_path(input_dir, filename):
    _, path = _input_path(input_dir, filename)
    _video_name(os.path.basename(path))
    if not os.path.isfile(path):
        raise VideoFileError("The video no longer exists. Refresh the gallery.", 404)
    return path


def list_input_videos(input_dir, directory=""):
    _, path = _input_path(input_dir, directory, allow_root=True)
    if not os.path.isdir(path):
        raise VideoFileError("The directory no longer exists. Return to its parent.", 404)
    directories, mtimes = [], {}
    with os.scandir(path) as entries:
        for entry in entries:
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir:
                    _validate_component(entry.name)
                elif entry.is_file(follow_symlinks=False):
                    if os.path.splitext(entry.name)[1].lower() not in VIDEO_EXTENSIONS:
                        continue
                    _video_name(entry.name)
                else:
                    continue
                _plain_child(path, entry.name)
                relative = f"{directory}/{entry.name}" if directory else entry.name
                if is_dir:
                    directories.append(relative)
                else:
                    mtimes[relative] = entry.stat(follow_symlinks=False).st_mtime
            except (VideoFileError, OSError):
                continue
    return {
        "directory": directory, "directories": sorted(directories),
        "files": sorted(mtimes), "mtimes": mtimes, "extensions": sorted(VIDEO_EXTENSIONS),
    }


def list_input_video_paths(input_dir):
    pending, files = [""], []
    while pending:
        try:
            listing = list_input_videos(input_dir, pending.pop())
        except (VideoFileError, OSError):
            continue
        pending.extend(listing["directories"])
        files.extend(listing["files"])
    return sorted(files)


def rename_input_video(input_dir, filename, new_name):
    source = input_video_path(input_dir, filename)
    _video_name(new_name)
    if os.path.splitext(new_name)[1] != os.path.splitext(filename)[1]:
        raise VideoFileError("Keep the original video extension.")
    target = _plain_child(os.path.dirname(source), new_name)
    relative = filename.rpartition("/")[0]
    relative = f"{relative}/{new_name}" if relative else new_name
    if filename != relative:
        _move_without_overwrite(source, target)
    return {"filename": relative, "mtime": os.path.getmtime(target)}


def delete_input_video(input_dir, filename):
    source = input_video_path(input_dir, filename)
    _, trash = _trash_root(input_dir, create=True)
    token = uuid.uuid4().hex
    entry = os.path.join(trash, token)
    os.mkdir(entry)
    metadata_path = os.path.join(entry, "metadata.json")
    try:
        with open(metadata_path, "x", encoding="utf-8") as handle:
            json.dump({
                "filename": filename, "type": "video",
                "deleted_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }, handle, ensure_ascii=False)
        _move_without_overwrite(source, os.path.join(entry, os.path.basename(source)))
    except Exception:
        if os.path.isfile(metadata_path):
            os.unlink(metadata_path)
        os.rmdir(entry)
        raise
    return {"filename": filename, "token": token}


def restore_input_video(input_dir, token):
    if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{32}", token):
        raise VideoFileError("Invalid restore token.")
    root, trash = _trash_root(input_dir)
    entry = _plain_child(trash, token)
    metadata_path = _plain_child(entry, "metadata.json")
    try:
        with open(metadata_path, encoding="utf-8") as handle:
            metadata = json.load(handle)
    except FileNotFoundError as error:
        raise VideoFileError("The deleted video is no longer available.", 404) from error
    if not isinstance(metadata, dict) or metadata.get("type") != "video":
        raise VideoFileError("Invalid deleted video metadata.")
    filename = metadata.get("filename")
    _, target = _input_path(root, filename)
    source = _plain_child(entry, _video_name(os.path.basename(target)))
    if not os.path.isfile(source) or not os.path.isdir(os.path.dirname(target)):
        raise VideoFileError("The video or its original directory is missing.", 404)
    _move_without_overwrite(source, target)
    try:
        os.unlink(metadata_path)
        os.rmdir(entry)
    except OSError:
        pass
    return {"filename": filename, "mtime": os.path.getmtime(target)}


def video_info(input_dir, filename):
    """Read container headers on selection, without decoding the entire video."""
    path = input_video_path(input_dir, filename)
    with av.open(path) as container:
        if not container.streams.video:
            raise VideoFileError("No video stream found.", 422)
        stream = container.streams.video[0]
        fps = float(stream.average_rate or stream.guessed_rate or 0)
        duration = (
            float(stream.duration * stream.time_base)
            if stream.duration is not None and stream.time_base
            else (container.duration or 0) / av.time_base
        )
        return {
            "width": stream.width, "height": stream.height,
            "frames": stream.frames or None, "fps": fps, "duration": duration,
        }


def video_thumbnail(input_dir, filename):
    """Scale before RGB conversion. Only try extra frames for a black opening."""
    path = input_video_path(input_dir, filename)
    with av.open(path) as container:
        if not container.streams.video:
            raise VideoFileError("No video stream found.", 422)
        image = None
        for frame in islice(container.decode(video=0), 3):
            scale = min(1, 512 / max(frame.width, frame.height))
            image = frame.to_image(
                width=max(1, round(frame.width * scale)),
                height=max(1, round(frame.height * scale)),
            )
            if any(peak > 12 for _, peak in image.getextrema()):
                break
        if image is None:
            raise VideoFileError("Video has no decodable frames.", 422)
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=82)
    return buffer.getvalue()
