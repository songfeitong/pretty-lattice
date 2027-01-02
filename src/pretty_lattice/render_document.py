"""RenderDocument v1, the Cartesian wire format shared with the browser."""

from __future__ import annotations

import math
from collections.abc import Mapping
from types import MappingProxyType
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PositiveFloat,
    PrivateAttr,
    field_validator,
    model_serializer,
    model_validator,
)

from ._buffers import (
    MAX_BUFFER_BYTES,
    MAX_BUFFERS,
    MAX_TOTAL_BUFFER_BYTES,
    AssetId,
    validate_assets,
)
from ._fonts import MAX_FONTS, FontId, check_font_budget, font_digest

MAX_CYLINDERS = 250_000

MATERIAL_PRESETS = ("modern-matte", "classic-matte", "glossy", "metallic", "2-5d", "2d")
MaterialPreset = Literal["modern-matte", "classic-matte", "glossy", "metallic", "2-5d", "2d"]
Shading = Literal["lit", "unlit"]
VerticalAlign = Literal["baseline", "middle", "top", "bottom"]
HorizontalAlign = Literal["left", "center", "right"]
LegendSwatchKind = Literal["sphere", "face", "isosurface", "line", "arrow"]
LegendLayout = Literal["horizontal", "vertical"]
LegendPosition = Literal["bottom", "right", "top", "left"]
LegendSwatchSizing = Literal["uniform", "relative"]
MAX_LEGEND_ENTRIES = 128

Vec3 = Annotated[list[float], Field(min_length=3, max_length=3)]
Vec2 = Annotated[list[float], Field(min_length=2, max_length=2)]
HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$"), AfterValidator(str.lower)]
Fraction = Annotated[float, Field(ge=0, le=1)]
Dimension = Annotated[int, Field(ge=64, le=6000)]
Triangle = Annotated[list[int], Field(min_length=3, max_length=3)]
Edge = Annotated[list[int], Field(min_length=2, max_length=2)]


def _integer(value: object) -> int:
    if type(value) is not int:
        raise ValueError("Expected an integer.")
    return value


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


class _Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False, frozen=True)


class _MaterialModel(_Model):
    material: MaterialPreset | None = None

    @field_validator("material", mode="before")
    @classmethod
    def _reject_null_material(cls, value: object) -> object:
        if value is None:
            raise ValueError("Omit material instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize_material(self, handler):
        result = handler(self)
        if self.material is None:
            result.pop("material", None)
        return result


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


class Sphere(_MaterialModel):
    center: Vec3
    radius: PositiveFloat
    color: HexColor
    opacity: Fraction
    shading: Shading = "lit"


class _Segment(_MaterialModel):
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


class Mesh(_MaterialModel):
    vertices: list[Vec3]
    triangles: list[Triangle] = Field(max_length=500_000)
    color: HexColor
    opacity: Fraction
    depthMode: Literal["shell"]
    edges: MeshEdges | None
    edgeIndices: list[Edge] | None = Field(default=None, min_length=1, max_length=1_500_000)
    shading: Shading = "lit"
    normals: list[Vec3] | None = None
    flatShading: bool = False
    side: Literal["front", "double"] = "double"

    @field_validator("normals", "edgeIndices", mode="before")
    @classmethod
    def _reject_null_arrays(cls, value, info):
        if value is None:
            raise ValueError(f"Omit {info.field_name} instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        result = handler(self)
        if self.material is None:
            result.pop("material", None)
        if self.normals is None:
            result.pop("normals", None)
        if self.edgeIndices is None:
            result.pop("edgeIndices", None)
        if not self.flatShading:
            result.pop("flatShading", None)
        if self.side == "double":
            result.pop("side", None)
        return result

    @model_validator(mode="after")
    def _check_triangles(self) -> Self:
        if self.normals is not None:
            if self.flatShading:
                raise ValueError("Cannot combine normals with flatShading.")
            if len(self.normals) != len(self.vertices) or any(
                math.hypot(*n) <= 1e-12 for n in self.normals
            ):
                raise ValueError("Expected one non-zero normal per vertex.")
        pending = set()
        if self.edgeIndices is not None:
            if self.edges is None or len(self.edgeIndices) > 3 * len(self.triangles):
                raise ValueError("edgeIndices requires an edge style and triangle edges.")
            pending = {(min(i, j), max(i, j)) for i, j in self.edgeIndices}
            if len(pending) != len(self.edgeIndices):
                raise ValueError("Duplicate edge in edgeIndices.")
        for i, j, k in self.triangles:
            if min(i, j, k) < 0 or max(i, j, k) >= len(self.vertices):
                raise ValueError("Triangle index out of bounds.")
            a, b, c = self.vertices[i], self.vertices[j], self.vertices[k]
            ab = [b[d] - a[d] for d in range(3)]
            ac = [c[d] - a[d] for d in range(3)]
            if not any(_cross(ab, ac)):
                raise ValueError("Degenerate triangle.")
            if pending:
                for u, v in ((i, j), (j, k), (k, i)):
                    pending.discard((min(u, v), max(u, v)))
        if pending:
            raise ValueError("edgeIndices must reference edges of the supplied triangles.")
        return self


class MeshBuffer(_MaterialModel):
    sha256: AssetId
    layout: Literal["p3f32-n3f32-i3u32-le"]
    meshOrigin: Vec3
    vertexCount: Annotated[int, BeforeValidator(_integer), Field(ge=3)]
    triangleCount: Annotated[int, BeforeValidator(_integer), Field(ge=1, le=500_000)]
    color: HexColor
    opacity: Fraction
    shading: Shading = "lit"
    side: Literal["front", "double"] = "front"
    flatShading: bool = False

    @model_validator(mode="after")
    def _check_size(self) -> Self:
        if 24 * self.vertexCount + 12 * self.triangleCount > MAX_BUFFER_BYTES:
            raise ValueError("Mesh buffer exceeds 32 MiB.")
        return self


class SlicePlane(_Model):
    sha256: AssetId
    layout: Literal["rgba8-srgb"]
    width: Annotated[int, BeforeValidator(_integer), Field(ge=1, le=4096)]
    height: Annotated[int, BeforeValidator(_integer), Field(ge=1, le=4096)]
    origin: Vec3
    u: Vec3
    v: Vec3
    opacity: Fraction
    filter: Literal["nearest", "linear"] = "linear"

    @model_validator(mode="after")
    def _check_area(self) -> Self:
        if 4 * self.width * self.height > MAX_BUFFER_BYTES:
            raise ValueError("Slice buffer exceeds 32 MiB.")
        if not math.hypot(*_cross(self.u, self.v)) > 1e-10:
            raise ValueError("Slice axes must span a non-zero area.")
        return self


class Dash(_Model):
    length: PositiveFloat
    gap: PositiveFloat


class Line(_Model):
    start: Vec3
    end: Vec3
    opacity: Fraction
    widthPx: PositiveFloat
    color: HexColor
    dash: Dash | None

    @model_validator(mode="after")
    def _check_length(self) -> Self:
        if math.dist(self.start, self.end) < 1e-10:
            raise ValueError("Segment length must be at least 1e-10.")
        return self


class Label(_Model):
    anchor: Vec3
    offsetPx: Vec2
    text: str = Field(min_length=1)
    fontSizePx: PositiveFloat
    font: FontId | None = None
    color: HexColor
    opacity: Fraction
    align: HorizontalAlign
    valign: VerticalAlign = "baseline"

    @field_validator("font", mode="before")
    @classmethod
    def _reject_null_font(cls, value: object) -> object:
        if value is None:
            raise ValueError("font must be omitted or a 64-character lowercase hex SHA-256 string.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        # Other v1 fields require explicit nulls, so exclude_none cannot apply globally.
        label = handler(self)
        if self.font is None:
            label.pop("font", None)
        return label


class Export(_Model):
    format: Literal["png", "pdf"]
    supersampling: Annotated[Literal[1, 2, 4], BeforeValidator(_integer)]
    meshQuality: Literal["low", "medium", "high", "xhigh"]


class LegendExport(_Model):
    format: Literal["png", "pdf"]
    supersampling: Annotated[Literal[1, 2, 4], BeforeValidator(_integer)]


class LegendEntrySpec(_Model):
    label: str = Field(max_length=256)
    kind: LegendSwatchKind
    color: HexColor
    secondaryColor: HexColor | None = None
    opacity: Fraction = 1.0
    material: MaterialPreset = "modern-matte"
    shading: Shading = "lit"
    scale: float = Field(default=1.0, ge=0.5, le=1.35)
    edgeColor: HexColor | None = None
    edgeOpacity: Fraction | None = None
    edgeWidthPx: PositiveFloat | None = None
    dash: Dash | None = None
    lineWidth: float | None = Field(default=None, ge=0.25, le=4.0)

    @field_validator(
        "secondaryColor",
        "edgeColor",
        "edgeOpacity",
        "edgeWidthPx",
        "dash",
        "lineWidth",
        mode="before",
    )
    @classmethod
    def _reject_null_optional(cls, value: object) -> object:
        if value is None:
            raise ValueError("Omit optional legend entry fields instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        result = handler(self)
        for key in (
            "secondaryColor",
            "edgeColor",
            "edgeOpacity",
            "edgeWidthPx",
            "dash",
            "lineWidth",
        ):
            if getattr(self, key) is None:
                result.pop(key, None)
        return result


class DocumentLegend(_Model):
    entries: list[LegendEntrySpec] = Field(min_length=1, max_length=MAX_LEGEND_ENTRIES)
    layout: LegendLayout | None = None
    position: LegendPosition | None = None
    fontSizePx: float | None = Field(default=None, gt=0, le=512)
    font: FontId | None = None
    textColor: HexColor | None = None
    swatchSizePx: float | None = Field(default=None, gt=0, le=1024)
    paddingPx: float | None = Field(default=None, ge=0)
    gapPx: float | None = Field(default=None, ge=0)
    itemGapPx: float | None = Field(default=None, ge=0)
    textGapPx: float | None = Field(default=None, ge=0)

    @field_validator(
        "layout",
        "position",
        "fontSizePx",
        "font",
        "textColor",
        "swatchSizePx",
        "paddingPx",
        "gapPx",
        "itemGapPx",
        "textGapPx",
        mode="before",
    )
    @classmethod
    def _reject_null_optional(cls, value: object) -> object:
        if value is None:
            raise ValueError("Omit optional legend fields instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        result = handler(self)
        for key in (
            "layout",
            "position",
            "fontSizePx",
            "font",
            "textColor",
            "swatchSizePx",
            "paddingPx",
            "gapPx",
            "itemGapPx",
            "textGapPx",
        ):
            if getattr(self, key) is None:
                result.pop(key, None)
        return result


class LegendDocument(_Model):
    _font_assets: dict[str, bytes] = PrivateAttr(default_factory=dict)

    version: Annotated[Literal[1], BeforeValidator(_integer)] = 1
    entries: list[LegendEntrySpec] = Field(min_length=1, max_length=MAX_LEGEND_ENTRIES)
    layout: LegendLayout = "horizontal"
    background: Literal["transparent"] | HexColor = "transparent"
    fontSizePx: float = Field(default=28, gt=0, le=512)
    font: FontId | None = None
    textColor: HexColor | None = None
    swatchSizePx: float | None = Field(default=None, gt=0, le=1024)
    paddingPx: float | None = Field(default=None, ge=0)
    itemGapPx: float | None = Field(default=None, ge=0)
    textGapPx: float | None = Field(default=None, ge=0)
    export: LegendExport = Field(
        default_factory=lambda: LegendExport(format="png", supersampling=2)
    )

    @field_validator(
        "font", "textColor", "swatchSizePx", "paddingPx", "itemGapPx", "textGapPx", mode="before"
    )
    @classmethod
    def _reject_null_optional(cls, value: object) -> object:
        if value is None:
            raise ValueError("Omit optional legend document fields instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        result = handler(self)
        for key in ("font", "textColor", "swatchSizePx", "paddingPx", "itemGapPx", "textGapPx"):
            if getattr(self, key) is None:
                result.pop(key, None)
        return result

    @property
    def font_assets(self) -> Mapping[str, bytes]:
        return MappingProxyType(self._font_assets)

    def with_font_assets(self, assets: Mapping[str, bytes]) -> Self:
        document = self.model_copy()
        document._font_assets = dict(assets)
        document.validate_font_assets()
        return document

    def _font_ids(self) -> set[str]:
        return {self.font} if self.font is not None else set()

    def validate_font_assets(self) -> None:
        required = self._font_ids()
        if missing := required - self._font_assets.keys():
            raise ValueError(
                f"Missing font asset {min(missing)}. Attach bytes with with_font_assets()."
            )
        if self._font_assets.keys() - required:
            raise ValueError("Unreferenced font asset.")
        for digest, data in self._font_assets.items():
            if font_digest(data) != digest:
                raise ValueError(f"Font SHA-256 mismatch for {digest}.")
        check_font_budget(self._font_assets)


class RenderDocument(_Model):
    _buffer_assets: dict[str, bytes] = PrivateAttr(default_factory=dict)
    _font_assets: dict[str, bytes] = PrivateAttr(default_factory=dict)

    version: Annotated[Literal[1], BeforeValidator(_integer)]
    camera: CameraSpec
    frame: FrameSpec
    background: Literal["transparent"] | HexColor
    material: MaterialPreset
    lighting: Lighting
    fog: Fog | None
    spheres: list[Sphere] = Field(max_length=100_000)
    cylinders: list[Cylinder] = Field(max_length=MAX_CYLINDERS)
    arrows: list[Arrow] = Field(max_length=100_000)
    meshes: list[Mesh]
    lines: list[Line] = Field(max_length=250_000)
    labels: list[Label] = Field(max_length=10_000)
    legend: DocumentLegend | None = None
    export: Export
    meshBuffers: list[MeshBuffer] = Field(default_factory=list, max_length=MAX_BUFFERS)
    slices: list[SlicePlane] = Field(default_factory=list, max_length=MAX_BUFFERS)

    @field_validator("legend", mode="before")
    @classmethod
    def _reject_null_legend(cls, value: object) -> object:
        if value is None:
            raise ValueError("Omit legend instead of passing null.")
        return value

    @model_serializer(mode="wrap")
    def _serialize(self, handler):
        result = handler(self)
        if self.legend is None:
            result.pop("legend", None)
        if not self.meshBuffers:
            result.pop("meshBuffers", None)
        if not self.slices:
            result.pop("slices", None)
        return result

    @property
    def buffer_assets(self) -> Mapping[str, bytes]:
        return MappingProxyType(self._buffer_assets)

    def with_buffer_assets(self, assets: Mapping[str, bytes]) -> Self:
        """Attach the exact set of mesh and texture bytes referenced by the document."""
        document = self.model_copy()
        document._buffer_assets = dict(assets)
        document.validate_buffer_assets()
        return document

    def validate_buffer_assets(self) -> None:
        validate_assets(self.meshBuffers, self.slices, self._buffer_assets)

    @property
    def font_assets(self) -> Mapping[str, bytes]:
        """Custom fonts for this document. Only their hashes appear in JSON."""
        return MappingProxyType(self._font_assets)

    def with_font_assets(self, assets: Mapping[str, bytes]) -> Self:
        """Attach the exact set of fonts referenced by a JSON-loaded document."""
        document = self.model_copy()
        document._font_assets = dict(assets)
        document.validate_font_assets()
        return document

    def _font_ids(self) -> set[str]:
        ids = {label.font for label in self.labels if label.font is not None}
        if self.legend is not None and self.legend.font is not None:
            ids.add(self.legend.font)
        return ids

    def validate_font_assets(self) -> None:
        required = self._font_ids()
        if missing := required - self._font_assets.keys():
            raise ValueError(
                f"Missing font asset {min(missing)}. Attach bytes with with_font_assets()."
            )
        if self._font_assets.keys() - required:
            raise ValueError("Unreferenced font asset.")
        for digest, data in self._font_assets.items():
            if font_digest(data) != digest:
                raise ValueError(f"Font SHA-256 mismatch for {digest}.")
        check_font_budget(self._font_assets)

    @model_validator(mode="after")
    def _check_budgets(self) -> Self:
        if len(self._font_ids()) > MAX_FONTS:
            raise ValueError("A document can reference at most 16 custom fonts.")
        if max(self.frame.widthPx, self.frame.heightPx) * self.export.supersampling > 8192:
            raise ValueError("Supersampled dimensions exceed 8192 pixels.")
        sizes: dict[str, int] = {}
        for mesh in self.meshBuffers:
            size = 24 * mesh.vertexCount + 12 * mesh.triangleCount
            if mesh.sha256 in sizes and sizes[mesh.sha256] != size:
                raise ValueError("Conflicting sizes for the same buffer.")
            sizes[mesh.sha256] = size
        mesh_ids = set(sizes)
        for plane in self.slices:
            if plane.sha256 in mesh_ids:
                raise ValueError("Mesh and slice buffer IDs must be disjoint.")
            size = 4 * plane.width * plane.height
            if plane.sha256 in sizes and sizes[plane.sha256] != size:
                raise ValueError("Conflicting sizes for the same buffer.")
            sizes[plane.sha256] = size
        if len(sizes) > MAX_BUFFERS:
            raise ValueError("At most 64 distinct buffers are allowed.")
        if sum(sizes.values()) > MAX_TOTAL_BUFFER_BYTES:
            raise ValueError("Total buffer size exceeds 32 MiB.")
        triangles = sum(len(mesh.triangles) for mesh in self.meshes)
        if triangles + sum(mesh.triangleCount for mesh in self.meshBuffers) > 500_000:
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
