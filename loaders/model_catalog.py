"""Read-only model discovery. The client names a registered model, never a media path."""

import os
from functools import cmp_to_key, lru_cache
from pathlib import Path
import stat

import folder_paths

TABS = {
    "loras": ("loras",),
    "checkpoints": ("checkpoints", "diffusion_models"),
    "embeddings": ("embeddings",),
}
KINDS = frozenset(kind for group in TABS.values() for kind in group)
PICTURES = (".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif")
VIDEOS = (".mp4", ".webm", ".mov", ".mkv")
# comfy.sd1_clip.load_embed checks the exact name, then these suffixes in order.
EMBEDDING_SUFFIXES = (".safetensors", ".pt", ".bin")


def _windows_sort_key():
    if os.name != "nt":
        return None
    import ctypes

    try:
        compare = ctypes.WinDLL("shlwapi").StrCmpLogicalW
    except (OSError, AttributeError):
        return None
    compare.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p)
    compare.restype = ctypes.c_int
    return cmp_to_key(compare)


_logical_key = _windows_sort_key()


def relative_name(value):
    if not isinstance(value, str) or ":" in value or "\0" in value:
        raise ValueError("需要有效的模型相对路径。")
    value = value.replace("\\", "/")
    if any(not part or part in (".", "..", ".git") or part.endswith((" ", ".")) for part in value.split("/")):
        raise ValueError("模型路径包含无效目录。")
    return value


def extensions(kind):
    if kind not in KINDS:
        raise ValueError("未知模型类别。")
    return folder_paths.folder_names_and_paths[kind][1]


def path_key(name):
    return os.path.normcase(name).replace("\\", "/")


def linked(info):
    return (stat.S_ISLNK(info.st_mode) or
            bool(getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT))


def model_mount(path, root, kind):
    """Permit a top-level Windows junction into the same model category on another local drive."""
    if path.parent != root or not getattr(os.path, "isjunction", lambda _: False)(path):
        return False
    try:
        target = path.resolve(strict=True)
    except (OSError, RuntimeError):
        return False
    categories = {kind, "unet"} if kind == "diffusion_models" else {kind}
    return (len(target.drive) == 2 and target.parent.parent.name.lower() == "models"
            and target.parent.name.lower() in categories and target.is_dir())


def regular_file(path):
    try:
        info = path.lstat()
        return stat.S_ISREG(info.st_mode) and not linked(info)
    except OSError:
        return False


def resolve_model(kind, name):
    name = relative_name(name)
    if Path(name).suffix.lower() not in extensions(kind):
        raise ValueError("不支持的模型扩展名。")
    # Match the native loader's first registered root. Never fall through an
    # unsafe earlier match to a different model with the same relative path.
    for root in folder_paths.get_folder_paths(kind):
        path = Path(root)
        try:
            for part in name.split("/"):
                path /= part
                info = path.lstat()
                if linked(info) and not model_mount(path, Path(root), kind):
                    raise ValueError("模型目录内的链接不能用作模型路径。")
            if stat.S_ISREG(info.st_mode):
                return path
        except (FileNotFoundError, NotADirectoryError):
            continue
    raise FileNotFoundError(f"找不到模型 {name}，请重新选择或禁用此行。")


def _walk(root, kind):
    allowed = extensions(kind)
    pending = [root]
    while pending:
        directory = pending.pop()
        models = []
        videos = set()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if entry.name != ".git" and (not linked(entry.stat(follow_symlinks=False))
                                                        or model_mount(Path(entry.path), root, kind)):
                                pending.append(Path(entry.path))
                            continue
                        stem, ext = os.path.splitext(entry.name)
                        if ext.lower() in VIDEOS:
                            videos.add(stem.casefold())
                        if ext.lower() not in allowed:
                            continue
                        info = entry.stat(follow_symlinks=False)
                        if stat.S_ISREG(info.st_mode) and not linked(info):
                            models.append((Path(entry.path), info))
                    except OSError:
                        continue
        except (FileNotFoundError, PermissionError):
            continue
        for path, info in models:
            yield path.relative_to(root).as_posix(), info, path.stem.casefold() in videos


def embedding_text(name, known=None):
    """Use the short prompt form unless ComfyUI would resolve a different suffix."""
    name = relative_name(name)
    stem, suffix = os.path.splitext(name)
    suffix = path_key(suffix)

    def exists(candidate):
        if known is not None:
            return path_key(candidate) in known
        try:
            resolve_model("embeddings", candidate)
            return True
        except FileNotFoundError:
            return False

    token = name
    if suffix in EMBEDDING_SUFFIXES:
        preceding = EMBEDDING_SUFFIXES[:EMBEDDING_SUFFIXES.index(suffix)]
        exact_match = Path(stem).suffix.lower() in extensions("embeddings") and exists(stem)
        if not exact_match and not any(exists(stem + ext) for ext in preceding):
            token = stem
    return "embedding:" + token.replace("(", r"\(").replace(")", r"\)")


def list_models(tab, only_kind=None):
    if tab not in TABS or (only_kind is not None and only_kind not in TABS[tab]):
        raise ValueError("未知模型类别。")
    items = []
    sources = (only_kind,) if only_kind is not None else TABS[tab]
    for kind in sources:
        seen = set()
        for root in folder_paths.get_folder_paths(kind):
            for name, info, video in _walk(Path(root), kind):
                try:
                    relative_name(name)
                except ValueError:
                    continue
                key = path_key(name)
                if key in seen:
                    continue
                seen.add(key)
                items.append(dict(kind=kind, path=name, size=info.st_size,
                                  modified=info.st_mtime, video=video))
        if kind == "embeddings":
            for item in items:
                item["embedding"] = embedding_text(item["path"], seen)
    result = {"items": items, "caseInsensitive": os.path.normcase("A") == "a"}
    if _logical_key is not None:
        # Sort once on the system hosting the files. Filtering in the browser
        # retains this order even when its locale differs from Explorer's.
        items.sort(key=lambda item: (_logical_key(item["path"].rsplit("/", 1)[-1]),
                                     item["kind"], _logical_key(item["path"])))
        folders = {part for item in items for part in item["path"].split("/")[:-1]}
        result["windowsOrder"] = True
        result["folderNames"] = sorted(folders, key=_logical_key)
    return result


@lru_cache(maxsize=64)
def _media_names(directory, version):
    names = {}
    for path in directory.iterdir():
        suffix = path.suffix.lower()
        if suffix in PICTURES or suffix in VIDEOS:
            names[path_key(path.stem), suffix] = path
    return names


def companions(model, suffixes):
    """Case insensitive extensions, including uppercase JPEG/MP4 on Linux."""
    try:
        candidates = _media_names(model.parent, model.parent.stat().st_mtime_ns)
        for suffix in suffixes:
            path = candidates.get((path_key(model.stem), suffix))
            if path and regular_file(path):
                yield path
    except OSError:
        return


def samples(model, suffixes):
    directory = model.with_suffix("")
    try:
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or linked(info):
            return
        for path in sorted(directory.iterdir(), key=lambda p: p.name.casefold()):
            if path.suffix.lower() in suffixes and regular_file(path):
                yield path
    except OSError:
        return


def stamp(path):
    try:
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and not linked(info):
            return (info.st_mtime_ns, info.st_size)
    except OSError:
        pass
    return None
