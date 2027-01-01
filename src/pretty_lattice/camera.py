"""Orthographic camera and frame factories."""

import math
from dataclasses import dataclass

import numpy as np

from .geometry import _array, _unit, frame_from_edges
from .render_document import CameraSpec, FitFrame, FixedFrame


def _camera_axes(camera: CameraSpec) -> np.ndarray:
    """World-to-camera rows, with the same normalization as cameraBasis in the renderer."""
    if not isinstance(camera, CameraSpec):
        raise TypeError("Expected a resolved camera. Pass the cell to Camera.crystal().")
    outward, up = np.array([camera.outward, camera.up])
    outward /= np.abs(outward).max()
    up /= np.abs(up).max()
    right = _unit(np.cross(up, outward))
    outward = _unit(outward)
    return np.array([right, np.cross(outward, right), outward])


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

    @classmethod
    def orbit(cls, camera: CameraSpec, degrees: float, *, axis=(0, 0, 1)) -> CameraSpec:
        """Rotate a view about its target and a world-space axis (right-hand rule)."""
        from scipy.spatial.transform import Rotation

        direction = _unit(_array(axis, (3,), "axis"))
        angle = math.radians(math.remainder(degrees, 360))
        rotation = Rotation.from_rotvec(angle * direction)
        return cls.from_matrix(rotation.apply(_camera_axes(camera)), target=camera.target)

    @classmethod
    def interpolate(cls, start: CameraSpec, end: CameraSpec, t: float) -> CameraSpec:
        """Blend views along the shortest rotation and linearly move the target, 0 ≤ t ≤ 1."""
        from scipy.spatial.transform import Rotation, Slerp

        if not 0 <= t <= 1:
            raise ValueError("Expected a fraction between 0 and 1.")
        rotations = Rotation.from_matrix([_camera_axes(start), _camera_axes(end)])
        target = (1 - t) * np.array(start.target) + t * np.array(end.target)
        return cls.from_matrix(Slerp([0, 1], rotations)(t).as_matrix(), target=target)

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
