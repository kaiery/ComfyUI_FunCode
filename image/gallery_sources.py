"""Shared read-only gallery sources. Only explicit recent requests traverse Output."""

from collections import OrderedDict
from threading import Lock
from time import monotonic
from uuid import uuid4

import folder_paths

from .input_image_files import ImageFileError, file_version


def gallery_root(kind):
    if kind == "input":
        return folder_paths.get_input_directory()
    if kind == "output":
        return folder_paths.get_output_directory()
    raise ImageFileError("图库仅允许访问 Input 和 Output。")


def resolve_file(value, lookup):
    """Parse a workflow value, then validate the relative path and its media type."""
    if not isinstance(value, str) or not value:
        raise ImageFileError("请选择文件。")
    kind = "output" if value.endswith(" [output]") else "input"
    relative = value.removesuffix(f" [{kind}]")
    try:
        path = lookup(gallery_root(kind), relative)
    except ImageFileError as exc:
        if exc.status == 404:
            raise ImageFileError(f"找不到 {kind.title()} / {relative}，请重新选择。", 404) from exc
        raise
    return kind, relative, path


def fingerprint(value, lookup):
    kind, relative, path = resolve_file(value, lookup)
    return kind, relative, file_version(path)


def require_input(query, body):
    # Reject a read-only selection even if an Input namesake exists.
    for data in (query, body):
        if data.get("type", "input") != "input" or data.get("source", "input") != "input":
            raise ImageFileError("只能管理 Input 文件。", 403)


_PAGE_SIZE = 100
_snapshots = OrderedDict()
_lock = Lock()


def _scan(root, read_directory):
    pending, files = [""], []
    while pending:
        directory = pending.pop()
        try:
            listing = read_directory(root, directory)
        except (ImageFileError, OSError):
            if not directory:
                raise
            continue  # A subfolder was removed or became inaccessible during the scan.
        pending.extend(listing["directories"])
        files.extend((name, listing["mtimes"][name], listing["versions"][name]) for name in listing["files"])
    files.sort(key=lambda row: (-row[1], row[0]))
    return files


def _recent(query, read_directory):
    root = gallery_root("output")
    token = query.get("snapshot")
    offset = int(query.get("offset", "0"))
    order = query.get("sort", "mtime_desc")
    if offset < 0 or order not in ("mtime_desc", "mtime_asc", "default", "asc", "desc"):
        raise ImageFileError("无效的分页或排序参数。")
    # A new opening or a manual refresh always scans again. Search, sort and paging
    # reuse a bounded, immutable snapshot, so new renders cannot shift page boundaries.
    with _lock:
        key = (root, read_directory, token)
        snapshot = _snapshots.get(key)
        if snapshot and monotonic() - snapshot[0] < 600:
            _snapshots.move_to_end(key)
            rows = snapshot[1]
        else:
            rows = None
    if rows is None:
        if offset:
            raise ImageFileError("最近生成列表已过期，请刷新。", 409)
        rows = _scan(root, read_directory)
        token = uuid4().hex
        with _lock:
            _snapshots[(root, read_directory, token)] = (monotonic(), rows)
            while len(_snapshots) > 4:
                _snapshots.popitem(last=False)

    search = query.get("q", "").strip().casefold()
    if search:
        rows = [row for row in rows if search in row[0].casefold()]
    if order == "mtime_asc":
        rows = sorted(rows, key=lambda row: row[1])
    elif order != "mtime_desc":
        rows = sorted(rows, key=lambda row: row[0].casefold(), reverse=order == "desc")
    page = rows[offset:offset + _PAGE_SIZE]
    return {
        "type": "recent", "directory": "", "directories": [], "snapshot": token,
        "total": len(rows), "files": [name for name, _, _ in page],
        "mtimes": {name: mtime for name, mtime, _ in page},
        "versions": {name: version for name, _, version in page},
    }


def gallery_listing(query, read_directory):
    kind = query.get("type", "input")
    directory = query.get("directory", "")
    if kind == "recent":
        if directory:
            raise ImageFileError("最近生成不接受目录路径。")
        return _recent(query, read_directory)
    return {**read_directory(gallery_root(kind), directory), "type": kind}
