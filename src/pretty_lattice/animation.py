"""Render scientific scenes to a constant-rate H.264 movie."""

from __future__ import annotations

import math
import shutil
import subprocess
import time
from contextlib import closing, suppress
from dataclasses import dataclass
from io import BytesIO
from numbers import Real
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING

from .rendering import Session

if TYPE_CHECKING:
    from collections.abc import Callable

    from PIL.Image import Image

    from .render_protocol import Backend, RenderWarning
    from .rendering import RenderResult


@dataclass(frozen=True)
class AnimationResult:
    """Published movie and distinct render warnings in order of first occurrence."""

    path: Path
    frame_count: int
    fps: float
    width: int
    height: int
    warnings: tuple[RenderWarning, ...]
    backend: Backend
    webgl_renderer: str | None
    elapsed_ms: float

    @property
    def duration(self) -> float:
        """Video duration in seconds, independent of the simulation time step."""
        return self.frame_count / self.fps


def _ffmpeg() -> str:
    try:
        from imageio_ffmpeg import get_ffmpeg_exe
    except ImportError:
        if path := shutil.which("ffmpeg"):
            return path
        raise RuntimeError(
            "MP4 export requires FFmpeg with libx264. Install 'pretty-lattice[animation]' "
            "or put ffmpeg on PATH."
        ) from None
    return get_ffmpeg_exe()


def _compose_frame(compose, i, result):
    from PIL import Image

    image = compose(i, result)
    if not isinstance(image, Image.Image) or image.mode not in ("RGB", "RGBA"):
        raise TypeError("compose must return a Pillow RGB or opaque RGBA image.")
    if image.mode == "RGBA":
        if image.getchannel("A").getextrema() != (255, 255):
            raise ValueError("MP4 requires an opaque image from compose.")
        image = image.convert("RGB")
    if image.width % 2 or image.height % 2:
        raise ValueError("MP4 requires even width and height from compose.")
    buf = BytesIO()
    image.save(buf, "PNG", compress_level=1)
    return image.size, buf.getvalue()


def _send_frames(pipe, frames, compose):
    warnings = {}
    size = None
    count = 0
    for result in frames:
        warnings.update(dict.fromkeys(result.warnings))
        if compose is None:
            size, data = (result.width, result.height), result.data
        else:
            try:
                current, data = _compose_frame(compose, count, result)
                if size is not None and current != size:
                    raise ValueError("All composed frames must have the same dimensions.")
                size = current
            except Exception as exc:
                exc.add_note(f"While composing animation frame {count} (zero-based).")
                raise
        try:
            pipe.write(data)
        except BrokenPipeError:
            return None
        count += 1
    return count, size, result.backend, result.webgl_renderer, tuple(warnings)


def _encode(frames, output, fps, executable, compose):
    # Stage beside the destination so failures never replace a finished movie.
    with TemporaryDirectory(dir=output.parent, prefix=".prl-video-") as tmp:
        staged = Path(tmp) / "movie.mp4"
        # Some FFmpeg versions overwrite output color flags with unknown
        # PNG frame metadata. Tag the converted frames as well as the stream.
        filters = (
            "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,"
            "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
        )
        # Bound decoder queues and lookahead. FFmpeg's per-core defaults can
        # otherwise keep hundreds of MiB of full-resolution frames in flight.
        # fmt: off
        command = [
            executable, "-loglevel", "error", "-nostdin", "-xerror",
            "-f", "image2pipe", "-framerate", str(fps), "-c:v", "png", "-threads", "1",
            "-filter_threads", "2", "-i", "pipe:0",
            "-an", "-vf", filters,
            "-c:v", "libx264", "-crf", "16", "-preset", "fast", "-threads", "4",
            "-rc-lookahead", "12",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-movflags", "+faststart", str(staged),
        ]
        # fmt: on
        with (Path(tmp) / "stderr").open("w+b") as log:
            with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=log) as proc:
                try:
                    summary = _send_frames(proc.stdin, frames, compose)
                    try:
                        proc.stdin.close()
                    except BrokenPipeError:
                        summary = None
                    status = proc.wait()
                except BaseException:
                    proc.kill()
                    with suppress(BrokenPipeError):
                        proc.stdin.close()
                    raise
            if status or summary is None or not staged.is_file() or not staged.stat().st_size:
                log.seek(0)
                detail = log.read(4096).decode(errors="replace").strip()
                raise RuntimeError(f"FFmpeg failed to encode MP4 (exit {status}): {detail}")
        staged.replace(output)
    return summary


def animate(
    frames,
    output,
    *,
    fps=24,
    camera=None,
    frame=None,
    size=None,
    padding_px=48,
    background=None,
    supersampling=2,
    mesh_quality="high",
    compose: Callable[[int, RenderResult], Image] | None = None,
    backend="auto",
    browser=None,
    timeout=120,
) -> AnimationResult:
    """Render an iterable of scenes, ASE Atoms or pymatgen structures to an MP4.

    Each input produces one video frame. Structures use bonding=None, unmodified
    coordinates and the first structure's camera. Scenes keep their own cameras.
    An explicit camera overrides both. No atoms are matched or interpolated.

    By default fit the whole sequence at one scale, staging the documents in
    temporary storage. Supply frame=Frame.fixed(...) for one-pass streaming.
    Use even dimensions, an opaque background and a positive playback fps.
    Optionally compose(index, result) can annotate or combine panels. Return
    a constant-size opaque Pillow image. Indices begin at zero.
    timeout applies to each browser render. See Session.render_frames for PNGs.

        from ase.io import iread
        import pretty_lattice as pl
        movie = pl.animate(iread("md.traj"), "md.mp4", size=(1280, 720), fps=30)
    """
    start = time.monotonic()
    path = Path(output)
    if path.suffix.lower() != ".mp4":
        raise ValueError("Expected an .mp4 output path.")
    if not isinstance(fps, Real) or isinstance(fps, bool) or not math.isfinite(fps) or fps <= 0:
        raise ValueError("Expected a positive, finite fps.")
    if compose is not None and not callable(compose):
        raise TypeError("Expected a callable compose(index, result).")
    fps = float(fps)
    executable = _ffmpeg()
    with Session(browser=browser, backend=backend, timeout=timeout) as session:
        results = session._render_frames(
            frames,
            video=compose is None,
            camera=camera,
            frame=frame,
            size=size,
            padding_px=padding_px,
            background=background,
            supersampling=supersampling,
            mesh_quality=mesh_quality,
        )
        with closing(results):
            count, size, backend, renderer, warnings = _encode(
                results, path, fps, executable, compose
            )
    return AnimationResult(
        path=path,
        frame_count=count,
        fps=fps,
        width=size[0],
        height=size[1],
        warnings=warnings,
        backend=backend,
        webgl_renderer=renderer,
        elapsed_ms=(time.monotonic() - start) * 1000,
    )
