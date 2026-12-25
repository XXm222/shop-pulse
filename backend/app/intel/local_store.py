"""Standalone local file storage helpers for open-source industry intelligence."""

from __future__ import annotations

import os
from pathlib import Path

WORK = Path(__file__).resolve().parents[2] / "runtime" / "industry-intel"


def write(path: Path, data: bytes) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, data)
    finally:
        os.close(fd)
    tmp.replace(path)
