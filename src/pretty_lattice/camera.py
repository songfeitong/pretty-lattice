"""Orthographic camera and frame factories."""

import math
from dataclasses import dataclass

import numpy as np

from .geometry import _array, _unit, frame_from_edges
from .render_document import CameraSpec, FitFrame, FixedFrame


class Frame:
    """Fit geometry with pixel padding or fix the scale in pixels per Å."""

    @staticmethod
    def fit(width_px, height_px, *, padding_px=48) -> FitFrame:
        return FitFrame(mode="fit", widthPx=width_px, heightPx=height_px, paddingPx=padding_px)

    @staticmethod
    def fixed(width_px, height_px, *, pixels_per_angstrom) -> FixedFrame:
        return FixedFrame(
            mode="fixed",
            widthPx=width_px,
            heightPx=height_px,
            pixelsPerAngstrom=pixels_per_angstrom,
        )


@dataclass(frozen=True)
class _CrystalCamera:
    view: np.ndarray | None
    plane: np.ndarray | None
    up: np.ndarray | None
    roll_degrees: float
    target: np.ndarray

    def resolve(self, cell) -> CameraSpec:
        if cell is None:
            raise ValueError("Crystal camera requires a cell.")
        cell = _array(cell, (3, 3), "cell")
        if abs(np.linalg.det(cell)) < 1e-10:
            raise ValueError("Crystal camera requires a non-singular cell.")
        if self.view is None and self.plane is None:
            # Naumann standard view, matching viewMath.ts.
            vertical, basal, right = frame_from_edges(cell[2], cell[0])
            outward = _unit(basal + right / 3 + vertical / 6)
            up = frame_from_edges(outward, vertical)[1]
        else:
            if self.plane is not None:
                outward = _unit(self.plane @ np.linalg.inv(cell).T)
            else:
                outward = _unit(self.view @ cell)
            if self.up is not None:
                up = frame_from_edges(outward, self.up @ cell)[1]
            else:
                # crystalCamera.ts uses a cyclic permutation as screen right.
                direction = self.plane if self.plane is not None else self.view
                for axis in (np.roll(direction, 1) @ cell, cell[2], cell[0], *np.eye(3)[::-1]):
                    cross = np.cross(outward, axis)
                    if cross @ cross >= 1e-10:
                        up = _unit(cross)
                        break
        theta = math.radians(math.remainder(self.roll_degrees, 360))
        up = up * math.cos(theta) + np.cross(outward, up) * math.sin(theta)
        return Camera.cartesian(outward, up, self.target)


class Camera:
    """Create an orthographic view from Cartesian or crystal directions."""

    @staticmethod
    def cartesian(outward, up=(0, 0, 1), target=(0, 0, 0)) -> CameraSpec:
        z, y, _ = frame_from_edges(outward, up)
        return CameraSpec(
            outward=z.tolist(), up=y.tolist(), target=_array(target, (3,), "target").tolist()
        )

    @classmethod
    def from_matrix(cls, R, *, target=(0, 0, 0), convention="world_to_camera") -> CameraSpec:
        """Use a proper rotation matrix, e.g. scipy Rotation.as_matrix().

        The default world_to_camera convention has rows [right, up, outward]
        in world coordinates. Outward points toward the viewer. Use
        camera_to_world if these axes are columns. Target is in Å.
        """
        matrix = _array(R, (3, 3), "R")
        if convention == "camera_to_world":
            matrix = matrix.T
        elif convention != "world_to_camera":
            raise ValueError("Expected world_to_camera or camera_to_world.")
        if not np.allclose(matrix @ matrix.T, np.eye(3), atol=1e-7, rtol=0) or not math.isclose(
            np.linalg.det(matrix), 1, abs_tol=1e-7
        ):
            raise ValueError("R must be orthonormal with determinant +1.")
        return cls.cartesian(matrix[2], matrix[1], target)

    @staticmethod
    def crystal(cell=None, *, view=None, plane=None, up=None, roll_degrees=0.0, target=None):
        """Use direct [uvw] or reciprocal (hkl), with a direct-lattice up reference."""
        if view is not None and plane is not None:
            raise ValueError("view and plane are mutually exclusive.")
        if up is not None and view is None and plane is None:
            raise ValueError("up requires view or plane.")
        if not math.isfinite(roll_degrees):
            raise ValueError("Expected a finite roll.")

        def direction(v):
            if v is None:
                return None
            a = _array(v, (3,), "direction")
            scale = np.abs(a).max()
            if not scale:
                raise ValueError("Direction must be non-zero.")
            return a / scale

        camera = _CrystalCamera(
            direction(view),
            direction(plane),
            direction(up),
            roll_degrees,
            np.zeros(3) if target is None else _array(target, (3,), "target").copy(),
        )
        return camera if cell is None else camera.resolve(cell)
