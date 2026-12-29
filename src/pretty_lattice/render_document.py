"""RenderDocument v1, the Cartesian wire format shared with the browser."""

from __future__ import annotations

import math
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PositiveFloat,
    model_validator,
)

MAX_CYLINDERS = 250_000

Shading = Literal["lit", "unlit"]
VerticalAlign = Literal["baseline", "middle", "top", "bottom"]
HorizontalAlign = Literal["left", "center", "right"]

Vec3 = Annotated[list[float], Field(min_length=3, max_length=3)]
Vec2 = Annotated[list[float], Field(min_length=2, max_length=2)]
HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$"), AfterValidator(str.lower)]
Fraction = Annotated[float, Field(ge=0, le=1)]
Dimension = Annotated[int, Field(ge=64, le=6000)]
Triangle = Annotated[list[int], Field(min_length=3, max_length=3)]


def _integer(value: object) -> int:
    if type(value) is not int:
        raise ValueError("Expected an integer.")
    return value


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


class _Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False, frozen=True)


class CameraSpec(_Model):
    outward: Vec3
    up: Vec3
    target: Vec3

    @model_validator(mode="after")
    def _check_basis(self) -> Self:
        axes = []
        for vector in (self.outward, self.up):
            scale = max(map(abs, vector))
            if not scale:
                raise ValueError("Camera directions must be non-zero.")
            axes.append([v / scale for v in vector])
        if math.hypot(*_cross(*axes)) < 1e-10:
            raise ValueError("Camera directions must not be collinear.")
        return self


class FitFrame(_Model):
    mode: Literal["fit"]
    widthPx: Dimension
    heightPx: Dimension
    paddingPx: float = Field(ge=0)

    @model_validator(mode="after")
    def _check_padding(self) -> Self:
        if 2 * self.paddingPx >= min(self.widthPx, self.heightPx):
            raise ValueError("Frame padding leaves no drawable area.")
        return self


class FixedFrame(_Model):
    mode: Literal["fixed"]
    widthPx: Dimension
    heightPx: Dimension
    pixelsPerAngstrom: PositiveFloat


FrameSpec = Annotated[FitFrame | FixedFrame, Field(discriminator="mode")]


class Lighting(_Model):
    intensityScale: float = Field(ge=0)


class Fog(_Model):
    start: Fraction
    amount: Fraction


class Sphere(_Model):
    center: Vec3
    radius: PositiveFloat
    color: HexColor
    opacity: Fraction
    shading: Shading = "lit"


class _Segment(_Model):
    start: Vec3
    end: Vec3
    opacity: Fraction

    @model_validator(mode="after")
    def _check_length(self) -> Self:
        if math.dist(self.start, self.end) < 1e-10:
            raise ValueError("Segment length must be at least 1e-10.")
        return self


class Cylinder(_Segment):
    radius: PositiveFloat
    startColor: HexColor
    endColor: HexColor
    shading: Shading = "lit"


class Arrow(_Segment):
    shaftRadius: PositiveFloat
    headRadius: PositiveFloat
    headLength: PositiveFloat
    color: HexColor
    shading: Shading = "lit"

    @model_validator(mode="after")
    def _check_head(self) -> Self:
        if self.headLength >= math.dist(self.start, self.end):
            raise ValueError("Arrow head must be shorter than its segment.")
        return self


class MeshEdges(_Model):
    color: HexColor
    widthPx: PositiveFloat
    opacity: Fraction


class Mesh(_Model):
    vertices: list[Vec3]
    triangles: list[Triangle] = Field(max_length=500_000)
    color: HexColor
    opacity: Fraction
    depthMode: Literal["shell"]
    edges: MeshEdges | None
    shading: Shading = "lit"

    @model_validator(mode="after")
    def _check_triangles(self) -> Self:
        for i, j, k in self.triangles:
            if min(i, j, k) < 0 or max(i, j, k) >= len(self.vertices):
                raise ValueError("Triangle index out of bounds.")
            a, b, c = self.vertices[i], self.vertices[j], self.vertices[k]
            ab = [b[d] - a[d] for d in range(3)]
            ac = [c[d] - a[d] for d in range(3)]
            if not any(_cross(ab, ac)):
                raise ValueError("Degenerate triangle.")
        return self


class Dash(_Model):
    length: PositiveFloat
    gap: PositiveFloat


class Line(_Segment):
    widthPx: PositiveFloat
    color: HexColor
    dash: Dash | None


class Label(_Model):
    anchor: Vec3
    offsetPx: Vec2
    text: str = Field(min_length=1)
    fontSizePx: PositiveFloat
    color: HexColor
    opacity: Fraction
    align: HorizontalAlign
    valign: VerticalAlign = "baseline"


class Export(_Model):
    format: Literal["png", "pdf"]
    supersampling: Annotated[Literal[1, 2, 4], BeforeValidator(_integer)]
    meshQuality: Literal["low", "medium", "high", "xhigh"]


class RenderDocument(_Model):
    version: Annotated[Literal[1], BeforeValidator(_integer)]
    camera: CameraSpec
    frame: FrameSpec
    background: Literal["transparent"] | HexColor
    material: Literal["modern-matte", "classic-matte", "glossy", "metallic", "2-5d", "2d"]
    lighting: Lighting
    fog: Fog | None
    spheres: list[Sphere] = Field(max_length=100_000)
    cylinders: list[Cylinder] = Field(max_length=MAX_CYLINDERS)
    arrows: list[Arrow] = Field(max_length=100_000)
    meshes: list[Mesh]
    lines: list[Line] = Field(max_length=250_000)
    labels: list[Label] = Field(max_length=10_000)
    export: Export

    @model_validator(mode="after")
    def _check_budgets(self) -> Self:
        if max(self.frame.widthPx, self.frame.heightPx) * self.export.supersampling > 8192:
            raise ValueError("Supersampled dimensions exceed 8192 pixels.")
        if sum(len(mesh.triangles) for mesh in self.meshes) > 500_000:
            raise ValueError("Total triangle count exceeds 500000.")
        return self


class ProjectionMetadata(_Model):
    widthPx: int = Field(gt=0)
    heightPx: int = Field(gt=0)
    pixelsPerAngstrom: PositiveFloat
    right: Vec3
    up: Vec3
    outward: Vec3
    target: Vec3
    centerOffsetAngstrom: Vec2
    pixelConvention: Literal["canvas-edge"]

    @model_validator(mode="after")
    def _check_orientation(self) -> Self:
        if (
            any(abs(math.hypot(*v) - 1) > 1e-6 for v in (self.right, self.up, self.outward))
            or abs(math.sumprod(self.right, self.up)) > 1e-6
            or math.dist(_cross(self.right, self.up), self.outward) > 1e-6
        ):
            raise ValueError("Projection axes must be orthonormal and right-handed.")
        return self
