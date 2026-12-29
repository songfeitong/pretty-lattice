"""Bounded diagnostics for a long-lived Chromium process."""

from __future__ import annotations

import os
import re
import select
import threading
from typing import BinaryIO

_HEAD = 1024
_TAIL = 1792
_LINE_LIMIT = 480
_CONTEXT = 128
_MARKER_OVERLAP = len(b"No usable sandbox") - 1
_DIAGNOSTIC = re.compile(rb"FATAL|ERROR|No usable sandbox")


def _fatal(line: bytes) -> bool:
    return b"FATAL" in line or b"No usable sandbox" in line


class BrowserStderr:
    def __init__(self, pipe: BinaryIO):
        self._head = b""
        self._tail = b""
        self._size = 0
        self._lines: dict[bytes, int] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._reader = threading.Thread(target=self._drain, args=(pipe,), daemon=True)
        self._reader.start()

    def _drain(self, pipe: BinaryIO) -> None:
        # Only the reader closes the pipe. A descendant can keep the write end
        # open even after the browser's process group is gone.
        with pipe:
            fd = pipe.fileno()
            if os.name == "nt":
                os.set_blocking(fd, False)
                poll = None
            else:
                poll = select.poll()
                poll.register(pipe, select.POLLIN)
            while not self._stop.is_set():
                if poll is not None:
                    if not poll.poll(50):
                        continue
                    chunk = os.read(fd, 4096)
                else:
                    try:
                        chunk = os.read(fd, 4096)
                    except BlockingIOError:
                        self._stop.wait(0.05)
                        continue
                    except BrokenPipeError:
                        break
                if not chunk:
                    break
                with self._lock:
                    self._append(chunk)
                del chunk

    def _append(self, chunk: bytes) -> None:
        self._head += chunk[: _HEAD - len(self._head)]
        start = self._size - len(self._tail)
        window = self._tail + chunk
        self._size += len(chunk)
        self._tail = window[-_TAIL:]

        # Scan before markers leave the tail so split writes retain both
        # the Chromium prefix and the message, even on an unbounded line.
        end = len(window) - _TAIL + _CONTEXT
        pos = _CONTEXT
        while pos < end and (match := _DIAGNOSTIC.search(window, pos)):
            if match.start() >= end:
                break
            left = max(0, match.start() - _CONTEXT)
            left = max(left, window.rfind(b"\n", left, match.start()) + 1)
            right = window.find(b"\n", match.end(), left + _LINE_LIMIT)
            snippet_end = right + 1 if right >= 0 else left + _LINE_LIMIT
            if start + snippet_end > _HEAD:
                self._remember(window[left:snippet_end], start + left)
            # Back up only by the longest marker overlap so a split marker is
            # still found without re-matching markers already inside the slice.
            pos = right + 1 if right >= 0 else max(match.end(), snippet_end - _MARKER_OVERLAP)

    def _remember(self, line: bytes, offset: int) -> None:
        if line in self._lines:
            return
        # Bound both diagnostic bytes and omission markers. Keep earlier fatal
        # root causes intact instead of letting later errors or fatals evict them.
        while len(self._lines) >= 12 or sum(map(len, self._lines)) + len(line) > 2 * _LINE_LIMIT:
            victim = min(self._lines, key=_fatal)
            if _fatal(victim):
                return
            del self._lines[victim]
        self._lines[line] = offset

    def summary(self) -> str:
        self._reader.join(timeout=0.2)
        with self._lock:
            parts = [(0, self._head), (self._size - len(self._tail), self._tail)]
            parts.extend((offset, line) for line, offset in self._lines.items())
        output = bytearray()
        end = 0
        for start, data in sorted(parts):
            if start > end:
                output.extend(b"...\n" if output.endswith(b"\n") else b"\n...\n")
            output.extend(data[max(0, end - start) :])
            end = max(end, start + len(data))
        try:
            return output.decode()
        except UnicodeDecodeError:
            # A cut through a UTF-8 sequence must not expand the byte budget.
            return output.decode(errors="replace").replace("\ufffd", "?")

    def close(self) -> None:
        self._stop.set()
        self._reader.join(timeout=0.2)
