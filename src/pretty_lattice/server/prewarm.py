from __future__ import annotations

import importlib
import json
import logging
import threading
from collections.abc import Iterable
from typing import TYPE_CHECKING

import anyio
from anyio import CapacityLimiter, to_thread

if TYPE_CHECKING:
    from pretty_lattice.server.cache import RecentStructureCache
    from pretty_lattice.server.launch_session import LaunchSession

STRUCTURE_PREWARM_MODULES = (
    "pretty_lattice.structures.readers",
    "pretty_lattice.structures.scene_builder",
)
logger = logging.getLogger(__name__)


class LaunchPreviewHTTPError(Exception):
    """HTTP-mapped preview failure constructed off the event loop."""

    def __init__(self, status_code: int, detail: dict[str, object]) -> None:
        super().__init__(str(detail.get("message", "Structure preview failed.")))
        self.status_code = status_code
        self.detail = detail


def prewarm_structure_preview_dependencies(
    modules: Iterable[str] = STRUCTURE_PREWARM_MODULES,
) -> None:
    for module_name in modules:
        importlib.import_module(module_name)


def start_structure_preview_prewarm() -> threading.Thread:
    thread = threading.Thread(
        target=_prewarm_structure_preview_dependencies,
        name="pretty-lattice-structure-prewarm",
        daemon=True,
    )
    thread.start()
    return thread


def launch_session_preview_options(
    spec_dict: dict[str, object] | None,
) -> tuple[str | None, str | None, bool | None]:
    """Derive structure-preview arguments from an optional launch FigureSpec."""
    if not spec_dict:
        return None, None, None
    from pretty_lattice.figure_spec import needs_connectivity_for_spec, to_backend_bond_cutoffs

    bonding = spec_dict.get("bonding")
    algorithm = bonding.get("algorithm") if isinstance(bonding, dict) else None
    cutoffs = to_backend_bond_cutoffs(spec_dict)
    raw_cutoffs = json.dumps(cutoffs) if cutoffs else None
    include_connectivity = True if needs_connectivity_for_spec(spec_dict) else None
    return (
        algorithm if isinstance(algorithm, str) else None,
        raw_cutoffs,
        include_connectivity,
    )


def _build_launch_session_preview_sync(
    session: LaunchSession,
    cache: RecentStructureCache | None,
) -> dict[str, object]:
    from pretty_lattice.server.preview_service import (
        PREVIEW_STRUCTURE_CACHE,
        _build_structure_preview,
    )
    from pretty_lattice.structures.preview_limits import PreviewLimitExceeded
    from pretty_lattice.structures.readers import StructureReadError
    from pretty_lattice.structures.schema import (
        CustomBondRecalculationError,
        InvalidBondCutoffOverridesError,
        UnsupportedBondAlgorithmError,
        normalize_bond_algorithm,
        parse_bond_cutoff_overrides,
    )

    try:
        bond_algorithm, raw_cutoffs, include_connectivity = launch_session_preview_options(
            session.spec_dict
        )
        return _build_structure_preview(
            session.payload,
            filename=session.file_name,
            bond_algorithm=normalize_bond_algorithm(bond_algorithm),
            bond_cutoff_overrides=parse_bond_cutoff_overrides(raw_cutoffs),
            include_connectivity=include_connectivity,
            cache=cache if cache is not None else PREVIEW_STRUCTURE_CACHE,
        )
    except (
        UnsupportedBondAlgorithmError,
        StructureReadError,
        InvalidBondCutoffOverridesError,
    ) as exc:
        raise LaunchPreviewHTTPError(400, {"message": str(exc)}) from None
    except CustomBondRecalculationError as exc:
        raise LaunchPreviewHTTPError(
            422,
            {"code": "bond-recalculation-failed", "message": str(exc)},
        ) from None
    except PreviewLimitExceeded as exc:
        raise LaunchPreviewHTTPError(
            413,
            {"code": exc.code, "message": str(exc)},
        ) from None


async def run_launch_session_preview(
    session: LaunchSession,
    *,
    cache: RecentStructureCache | None = None,
    limiter: CapacityLimiter | None = None,
) -> dict[str, object]:
    """Compute a launch-session preview off the event loop under the shared limiter."""
    return await to_thread.run_sync(
        _build_launch_session_preview_sync,
        session,
        cache,
        abandon_on_cancel=False,
        limiter=limiter,
    )


class LaunchPreviewPrewarm:
    """One-shot lifespan prewarm shared across concurrent initial waiters.

    Runs through the same preview CapacityLimiter as interactive uploads, lets
    HTTP waiters cancel without aborting the shared parse, and releases its
    result once delivered so memory is freed and transient failures can retry.
    """

    def __init__(
        self,
        session: LaunchSession,
        *,
        cache: RecentStructureCache,
        limiter: CapacityLimiter,
    ) -> None:
        self._session = session
        self._cache = cache
        self._limiter = limiter
        self._done = anyio.Event()
        self._scene: dict[str, object] | None = None
        self._error: Exception | None = None
        self._waiters = 0
        self._delivered = False
        self._consumed = False

    @property
    def consumed(self) -> bool:
        return self._consumed

    def discard_if_idle(self) -> None:
        if self._done.is_set() and self._waiters == 0:
            self._scene = None
            self._error = None
            self._consumed = True

    async def run(self) -> None:
        try:
            self._scene = await run_launch_session_preview(
                self._session,
                cache=self._cache,
                limiter=self._limiter,
            )
        except Exception as exc:
            self._error = exc
        finally:
            self._done.set()

    async def consume(self) -> tuple[bool, dict[str, object] | None]:
        if self._consumed:
            return False, None
        self._waiters += 1
        try:
            await self._done.wait()
            if self._consumed:
                return False, None
            self._delivered = True
            if self._error is not None:
                raise self._error
            return True, self._scene
        finally:
            self._waiters -= 1
            if self._done.is_set() and self._delivered and self._waiters == 0:
                self._scene = None
                self._error = None
                self._consumed = True


def _prewarm_structure_preview_dependencies() -> None:
    try:
        prewarm_structure_preview_dependencies()
    except Exception:
        logger.exception(
            "Could not prepare the structure-processing backend. "
            "Structure loading may fail; restart with `prl --verbose` for request logs."
        )
