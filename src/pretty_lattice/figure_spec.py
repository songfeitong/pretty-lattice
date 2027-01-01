from __future__ import annotations

import json
import math
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated, Any, Literal, Never, get_args

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.json_schema import GenerateJsonSchema, JsonSchemaValue
from pydantic_core import CoreSchema

from pretty_lattice.structures.contract import BOND_ALGORITHM_LABELS, BondAlgorithm

FIGURE_SPEC_VERSION: Literal[1] = 1

# Keep synced with web/src/data/material-presets/catalog.json
# and src/pretty_lattice/data/colormaps/catalog.json.
Material = Literal["modern-matte", "classic-matte", "glossy", "metallic", "2-5d", "2d"]
ColorScheme = Literal["vesta-soft", "vesta", "jmol-soft", "jmol"]
ExportBackground = Literal["white", "black", "transparent"]
ExportFormat = Literal["png", "jpg", "pdf"]
ExportSupersampling = Literal[1, 2, 4]
MeshQuality = Literal["low", "medium", "high", "xhigh"]
AtomRadiusModel = Literal["uniform", "atomic", "vdw", "ionic"]
UnitCellLineStyle = Literal["solid", "dashed"]

MATERIAL_PRESETS = get_args(Material)
COLOR_SCHEMES = get_args(ColorScheme)
BOND_ALGORITHMS = tuple(BOND_ALGORITHM_LABELS)
EXPORT_BACKGROUNDS = get_args(ExportBackground)
EXPORT_FORMATS = get_args(ExportFormat)
EXPORT_SUPERSAMPLING_VALUES = get_args(ExportSupersampling)
MESH_QUALITIES = get_args(MeshQuality)
ATOM_RADIUS_MODELS = get_args(AtomRadiusModel)
UNIT_CELL_LINE_STYLES = get_args(UnitCellLineStyle)

_HEX_COLOR = r"^#[0-9a-fA-F]{6}$"
_SYMBOL = r"[^\s|](?:[^|]*[^\s|])?"
_PAIR = rf"^{_SYMBOL}\|{_SYMBOL}$"
_MAX_RENDER_SIDE = 8192


def _strict_integer(value: Any) -> int:
    if type(value) is not int:
        raise ValueError("Expected an integer.")
    return value


def _nonzero(vector: list[float]) -> list[float]:
    if max(map(abs, vector)) < 1e-10:
        raise ValueError("Vector must be non-zero (at least one magnitude >= 1e-10).")
    return vector


def _canonical_pairs[T](pairs: dict[str, T]) -> dict[str, T]:
    result = {}
    for key, value in pairs.items():
        canonical = "|".join(sorted(key.split("|")))
        if canonical in result:
            raise ValueError(f"Duplicate unordered element pair {key!r}.")
        result[canonical] = value
    return result


Version = Annotated[Literal[1], BeforeValidator(_strict_integer)]
Fraction = Annotated[float, Field(ge=0, le=1)]
LineScale = Annotated[float, Field(ge=0.5, le=5)]
Dimension = Annotated[int, Field(ge=64, le=6000)]
Vector = Annotated[
    list[float],
    Field(
        min_length=3,
        max_length=3,
        json_schema_extra={"contains": {"anyOf": [{"minimum": 1e-10}, {"maximum": -1e-10}]}},
    ),
    AfterValidator(_nonzero),
]
NonEmptyKey = Annotated[str, Field(pattern=r"^\S(?:.*\S)?$")]
ElementPair = Annotated[str, Field(pattern=_PAIR)]
HexColor = Annotated[str, Field(pattern=_HEX_COLOR)]


class FigureSpecValidationError(ValueError):
    """A file or validation error with RFC 6901 locations."""

    def __init__(self, message: str, *, errors: list[dict[str, str]]) -> None:
        super().__init__(message)
        self.errors = errors


class _StrictFigureModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    @field_validator("*", mode="before")
    @classmethod
    def _reject_explicit_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("Null values are not allowed. Omit optional fields instead.")
        return value


class FigureSourceSpec(_StrictFigureModel):
    sha256: str = Field(
        pattern=r"^[0-9a-fA-F]{64}$", description="SHA-256 hex digest of the structure file."
    )

    @field_validator("sha256")
    @classmethod
    def _lowercase(cls, value: str) -> str:
        return value.lower()


class PeriodicImagesSpec(_StrictFigureModel):
    boundary: bool = Field(True, description="Show images on cell boundaries.")
    bondedNeighbors: bool = Field(False, description="Show periodic one-hop bonded neighbors.")


class FigureStructureSpec(_StrictFigureModel):
    visible: bool = Field(True, description="Include the structure in the figure.")
    periodicImages: PeriodicImagesSpec | None = Field(None, description="Periodic image atoms.")


class BondCutoffRangeSpec(_StrictFigureModel):
    minAngstrom: float = Field(ge=0, description="Minimum bond length in angstroms.")
    maxAngstrom: float = Field(gt=0, description="Maximum length in angstroms, above minAngstrom.")

    @field_validator("maxAngstrom")
    @classmethod
    def _check_bounds(cls, value: float, info: ValidationInfo) -> float:
        if value <= info.data.get("minAngstrom", 0):
            raise ValueError("maxAngstrom must exceed minAngstrom.")
        return value


class FigureBondingSpec(_StrictFigureModel):
    algorithm: BondAlgorithm | None = Field(None, description="Override automatic bond perception.")
    cutoffs: (
        Annotated[
            dict[ElementPair, BondCutoffRangeSpec],
            Field(max_length=1024),
            AfterValidator(_canonical_pairs),
        ]
        | None
    ) = Field(None, description="Up to 1024 unique unordered ElementA|ElementB ranges.")


class FigureCameraSpec(_StrictFigureModel):
    view: Vector | None = Field(None, description="Direct lattice direction toward the viewer.")
    plane: Vector | None = Field(None, description="Reciprocal plane normal toward the viewer.")
    up: Vector | None = Field(None, description="Direct lattice up direction for view or plane.")
    rollDegrees: float = Field(
        0.0, description="Right-handed roll about the outward view vector in degrees, [-180, 180)."
    )

    @model_validator(mode="after")
    def _exclusive(self) -> FigureCameraSpec:
        if self.view is not None and self.plane is not None:
            raise ValueError("Camera view and plane are mutually exclusive.")
        return self

    @field_validator("up")
    @classmethod
    def _require_orientation(cls, value: Vector, info: ValidationInfo) -> Vector:
        view = info.data.get("view")
        plane = info.data.get("plane")
        if not (view or plane):
            raise ValueError("Camera up requires view or plane.")
        if view is not None:
            v_scale = max(abs(x) for x in view)
            u_scale = max(abs(x) for x in value)
            vx, vy, vz = (x / v_scale for x in view)
            ux, uy, uz = (x / u_scale for x in value)
            cx = vy * uz - vz * uy
            cy = vz * ux - vx * uz
            cz = vx * uy - vy * ux
            cross_norm = math.sqrt(cx * cx + cy * cy + cz * cz)
            v_norm = math.sqrt(vx * vx + vy * vy + vz * vz)
            u_norm = math.sqrt(ux * ux + uy * uy + uz * uz)
            if cross_norm < 1e-10 * v_norm * u_norm:
                raise ValueError("Camera up must not be collinear with view.")
        return value

    @field_validator("rollDegrees")
    @classmethod
    def _normalize_roll(cls, value: float) -> float:
        angle = math.remainder(value, 360)
        return -180.0 if angle == 180 else angle


class _ObjectOverride(_StrictFigureModel):
    visible: bool | None = Field(None, description="Override inherited visibility.")
    opacity: Fraction | None = Field(None, description="Override opacity from 0 to 1.")
    radiusAngstrom: float | None = Field(
        None, ge=0.01, description="Radius in angstroms (>= 0.01)."
    )


class AtomOverride(_ObjectOverride):
    color: HexColor | None = Field(None, description="Atom RGB color in #RRGGBB format.")


class BondOverride(_ObjectOverride):
    """Appearance of one bond family or relation."""


class FigureAtomsSpec(_StrictFigureModel):
    visible: bool = Field(True, description="Show atoms.")
    opacity: Fraction = Field(1.0, description="Atom opacity from 0 to 1.")
    colorScheme: ColorScheme = Field("vesta-soft", description="Element color palette.")
    autoDistinguishColors: bool = Field(True, description="Separate similar element colors.")
    radiusModel: AtomRadiusModel = Field("uniform", description="Base model for atom radii.")
    radiusScale: Fraction = Field(0.4, description="Global atom radius scale from 0 to 1.")
    elements: dict[NonEmptyKey, AtomOverride] | None = Field(None, description="By element key.")
    sites: dict[NonEmptyKey, AtomOverride] | None = Field(None, description="By site ID.")


class FigureBondsSpec(_StrictFigureModel):
    visible: bool = Field(
        True, description="Show bonds by default unless connectivity is deferred."
    )
    opacity: Fraction = Field(1.0, description="Bond opacity from 0 to 1.")
    radiusAngstrom: float = Field(
        0.1,
        ge=0,
        le=0.2,
        json_schema_extra={"anyOf": [{"const": 0}, {"minimum": 0.01}]},
        description="Cylinder radius in angstroms, 0 or 0.01 to 0.2.",
    )
    color: str = Field(
        "byAtom",
        pattern=r"^(byAtom|#[0-9a-fA-F]{6})$",
        description="Use byAtom for endpoint colors or a uniform #RRGGBB color.",
    )
    families: (
        Annotated[dict[ElementPair, BondOverride], AfterValidator(_canonical_pairs)] | None
    ) = Field(None, description="By unique unordered ElementA|ElementB pair.")
    relations: dict[NonEmptyKey, BondOverride] | None = Field(None, description="By relation ID.")

    @field_validator("radiusAngstrom")
    @classmethod
    def _check_radius(cls, value: float) -> float:
        if 0 < value < 0.01:
            raise ValueError("Bond radius must be zero or at least 0.01 angstrom.")
        return value


class FigurePolyhedraSpec(_StrictFigureModel):
    visible: bool = Field(False, description="Show coordination polyhedra.")
    opacity: Fraction = Field(0.75, description="Polyhedron opacity from 0 to 1.")
    edgeWidthScale: LineScale = Field(1.0, description="Edge width multiplier from 0.5 to 5.")


class FigureUnitCellSpec(_StrictFigureModel):
    visible: bool = Field(True, description="Show the unit cell.")
    opacity: Fraction = Field(1.0, description="Unit-cell opacity from 0 to 1.")
    lineStyle: UnitCellLineStyle = Field("solid", description="Unit-cell line style.")
    lineWidthScale: LineScale = Field(1.0, description="Line width multiplier from 0.5 to 5.")


class FigureLightingSpec(_StrictFigureModel):
    intensityScale: float = Field(1.0, ge=0.5, le=2, description="Light intensity multiplier.")


class FigureFogSpec(_StrictFigureModel):
    enabled: bool = Field(True, description="Enable depth fog.")
    start: Fraction = Field(0.4, description="Fog start as a fraction of scene depth.")
    amount: Fraction = Field(0.4, description="Fog strength from 0 to 1.")
    affectUnitCell: bool = Field(False, description="Apply fog to the unit cell.")


class FigureSceneSpec(_StrictFigureModel):
    material: Material = Field("modern-matte", description="Surface material.")
    lighting: FigureLightingSpec | None = Field(None, description="Scene lighting.")
    fog: FigureFogSpec | None = Field(None, description="Depth fog.")


class FigureLegendSpec(_StrictFigureModel):
    visible: bool = Field(False, description="Include the element legend.")
    layout: Literal["horizontal", "vertical"] = Field("horizontal", description="Legend layout.")
    swatchSizing: Literal["uniform", "relative"] = Field(
        "uniform", description="Uniform or gently radius-scaled atom swatches."
    )


class FigureAxesSpec(_StrictFigureModel):
    visible: bool = Field(False, description="Include crystallographic axes.")
    labels: bool = Field(True, description="Show labels for the a, b, c axes.")


class FigureExportSpec(_StrictFigureModel):
    widthPx: Dimension = Field(2000, description="Output width in pixels before supersampling.")
    heightPx: Dimension = Field(2000, description="Output height in pixels before supersampling.")
    sizing: Literal["fixed", "fit"] = Field(
        "fixed", description="Fixed size or fit projected aspect."
    )
    format: ExportFormat = Field("png", description="Output image format.")
    background: ExportBackground = Field(
        default_factory=lambda data: "white" if data.get("format") == "jpg" else "transparent",
        description="Default white for jpg, otherwise transparent. jpg requires opaque output.",
    )
    supersampling: Annotated[ExportSupersampling, BeforeValidator(_strict_integer)] = Field(
        2, description="Per-axis sampling factor. Sampled dimensions must each be <= 8192 pixels."
    )
    meshQuality: MeshQuality = Field("high", description="Mesh tessellation quality.")
    composition: Literal["combined", "separate"] = Field(
        "combined", description="Combine visible components or export them separately."
    )

    @field_validator("background")
    @classmethod
    def _check_background(cls, value: ExportBackground, info: ValidationInfo) -> ExportBackground:
        if value == "transparent" and info.data.get("format") == "jpg":
            raise ValueError("jpg does not support a transparent background.")
        return value


class FigureSpecPatch(_StrictFigureModel):
    """Sparse overrides. Unset fields inherit from the base before applying render defaults."""

    version: Version = Field(FIGURE_SPEC_VERSION, description="FigureSpec version, integer 1.")
    source: FigureSourceSpec | None = Field(None, description="Source structure integrity check.")
    structure: FigureStructureSpec | None = Field(
        None, description="Structure and periodic images."
    )
    bonding: FigureBondingSpec | None = Field(None, description="Bond perception and cutoffs.")
    camera: FigureCameraSpec | None = Field(
        None, description="Standard view when view and plane are omitted."
    )
    atoms: FigureAtomsSpec | None = Field(None, description="Atom appearance and overrides.")
    bonds: FigureBondsSpec | None = Field(None, description="Bond appearance and overrides.")
    polyhedra: FigurePolyhedraSpec | None = Field(None, description="Coordination polyhedra.")
    unitCell: FigureUnitCellSpec | None = Field(None, description="Unit-cell wireframe.")
    scene: FigureSceneSpec | None = Field(None, description="Material, lighting and fog.")
    legend: FigureLegendSpec | None = Field(None, description="Element legend.")
    axes: FigureAxesSpec | None = Field(None, description="Crystallographic axes.")
    export: FigureExportSpec | None = Field(None, description="Output and rendering settings.")


class FigureSpec(FigureSpecPatch):
    version: Version = Field(description="FigureSpec version, integer 1.")

    @field_validator("export")
    @classmethod
    def _check_budget(cls, value: FigureExportSpec) -> FigureExportSpec:
        # Bounding each dimension also bounds total pixels by 8192 squared.
        if max(value.widthPx, value.heightPx) * value.supersampling > _MAX_RENDER_SIDE:
            raise ValueError("Width and height after supersampling must each be <= 8192 pixels.")
        return value

    @property
    def visible_component_count(self) -> int:
        return sum(
            (
                self.structure is None or self.structure.visible,
                self.legend is not None and self.legend.visible,
                self.axes is not None and self.axes.visible,
            )
        )

    @model_validator(mode="after")
    def _check_components(self) -> FigureSpec:
        if not self.visible_component_count:
            raise ValueError("Select at least one visible component (structure, legend or axes).")
        return self


class _NoNullFigureSpecJsonSchema(GenerateJsonSchema):
    def nullable_schema(self, schema: CoreSchema) -> JsonSchemaValue:
        return self.generate_inner(schema["schema"])

    def default_schema(self, schema: CoreSchema) -> JsonSchemaValue:
        result = super().default_schema(schema)
        if result.get("default") is None:
            result.pop("default", None)
        return result

    def dict_schema(self, schema: CoreSchema) -> JsonSchemaValue:
        result = super().dict_schema(schema)
        if "patternProperties" in result:
            result["additionalProperties"] = False
        return result


def _json_pointer(loc: tuple[str | int, ...]) -> str:
    if loc and loc[-1] == "[key]":
        loc = loc[:-1]
    return "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in loc)


def _raise_validation_error(exc: ValidationError) -> Never:
    errors = []
    for err in exc.errors():
        if err["type"] == "default_factory_not_called":
            continue
        message = err["msg"].removeprefix("Value error, ")
        if err["type"] == "literal_error":
            message = f"Invalid value {err['input']!r}. {message}"
        errors.append({"pointer": _json_pointer(err["loc"]), "message": message})
    details = "\n".join(f"{item['pointer'] or '(root)'}: {item['message']}" for item in errors)
    raise FigureSpecValidationError(f"Invalid FigureSpec at {details}", errors=errors) from exc


def validate_figure_spec(data: Any) -> FigureSpec:
    """Validate a standalone FigureSpec, including render defaults for omitted settings."""
    if isinstance(data, FigureSpec):
        data = dump_figure_spec(data)
    try:
        return FigureSpec.model_validate(data)
    except ValidationError as exc:
        _raise_validation_error(exc)


def load_figure_spec(path: str | Path) -> FigureSpec:
    path = Path(path)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as exc:
        raise FigureSpecValidationError(
            f"Could not read FigureSpec file {path}: {exc}",
            errors=[{"pointer": "", "message": str(exc)}],
        ) from exc
    except json.JSONDecodeError as exc:
        raise FigureSpecValidationError(
            f"Invalid JSON in FigureSpec file {path}: {exc}",
            errors=[{"pointer": "", "message": str(exc)}],
        ) from exc
    return validate_figure_spec(payload)


def dump_figure_spec(spec: FigureSpecPatch) -> dict[str, Any]:
    """Preserve omitted fields, explicit zeroes and false values."""
    return spec.model_dump(mode="json", exclude_unset=True)


def _explicit_visibility(component: str, visible: bool) -> dict[str, Any]:
    return {
        "required": [component],
        "properties": {
            component: {"required": ["visible"], "properties": {"visible": {"const": visible}}}
        },
    }


def figure_spec_json_schema() -> dict[str, Any]:
    schema = FigureSpec.model_json_schema(schema_generator=_NoNullFigureSpecJsonSchema)
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "Pretty Lattice FigureSpec v1"
    schema["description"] = (
        "Omit optional fields to inherit defaults. Unknown properties and null are rejected. "
        "At least one of structure, legend or axes must be visible."
    )
    schema["$defs"]["FigureCameraSpec"].update(
        {
            "not": {"required": ["view", "plane"]},
            "if": {"required": ["up"]},
            "then": {"anyOf": [{"required": ["view"]}, {"required": ["plane"]}]},
        }
    )
    schema["$defs"]["FigureExportSpec"].update(
        {
            "if": {"required": ["format"], "properties": {"format": {"const": "jpg"}}},
            "then": {"properties": {"background": {"not": {"const": "transparent"}}}},
            "allOf": [
                {
                    "if": {
                        "properties": {"supersampling": {"const": factor}},
                        **({} if factor == 2 else {"required": ["supersampling"]}),
                    },
                    "then": {
                        "properties": {
                            side: {"maximum": _MAX_RENDER_SIDE // factor}
                            for side in ("widthPx", "heightPx")
                        }
                    },
                }
                for factor in (2, 4)
            ],
        }
    )
    schema["if"] = _explicit_visibility("structure", False)
    schema["then"] = {"anyOf": [_explicit_visibility(key, True) for key in ("legend", "axes")]}
    schema["examples"] = [
        {
            "version": 1,
            "camera": {"view": [1, 1, 0], "up": [0, 0, 1], "rollDegrees": 15},
            "atoms": {"elements": {"Ti": {"color": "#3b82f6"}}},
            "scene": {"material": "glossy"},
            "export": {"widthPx": 1600, "heightPx": 1200, "sizing": "fit"},
        },
        {
            "version": 1,
            "bonding": {"cutoffs": {"O|Ti": {"minAngstrom": 1.5, "maxAngstrom": 2.3}}},
            "camera": {"plane": [0, 0, 1]},
            "polyhedra": {"visible": True},
        },
    ]
    return schema


def _merge_fields(base: dict[str, Any], patch: dict[str, Any]) -> None:
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _merge_fields(base[key], value)
        else:
            base[key] = value


def _apply_patch(merged: dict[str, Any], patch: dict[str, Any]) -> None:
    if "camera" in merged and {"view", "plane"}.intersection(patch.get("camera", {})):
        for key in ("view", "plane", "up"):
            merged["camera"].pop(key, None)
    _merge_fields(merged, patch)


def merge_figure_patches(defaults: FigureSpecPatch, job: FigureSpecPatch) -> dict[str, Any]:
    """Layer batch overrides before checking inherited dimensions and visibility."""
    merged = dump_figure_spec(defaults)
    _apply_patch(merged, dump_figure_spec(job))
    return merged


def merge_cli_overrides_into_spec(
    base_spec: FigureSpec | None,
    overrides: Mapping[str, Any] | FigureSpecPatch,
) -> FigureSpec:
    """Consume the CLI-only standard marker before validating the sparse patch."""
    merged = dump_figure_spec(base_spec) if base_spec else {"version": FIGURE_SPEC_VERSION}
    if isinstance(overrides, Mapping):
        overrides = dict(overrides)
        camera = overrides.get("camera")
        if isinstance(camera, Mapping) and camera.get("standard") is True:
            if "view" in camera or "plane" in camera:
                message = "Camera standard, view and plane are mutually exclusive."
                raise FigureSpecValidationError(
                    message, errors=[{"pointer": "/camera", "message": message}]
                )
            overrides["camera"] = {k: v for k, v in camera.items() if k != "standard"}
            merged.pop("camera", None)
    try:
        patch = dump_figure_spec(FigureSpecPatch.model_validate(overrides))
    except ValidationError as exc:
        _raise_validation_error(exc)
    _apply_patch(merged, patch)
    return validate_figure_spec(merged)


def needs_connectivity_for_spec(spec: Mapping[str, Any]) -> bool:
    bonding = spec.get("bonding", {})
    bonds = spec.get("bonds", {})
    return bool(
        bonding.get("algorithm")
        or bonding.get("cutoffs")
        or bonds.get("visible") is True
        or spec.get("polyhedra", {}).get("visible") is True
        or spec.get("structure", {}).get("periodicImages", {}).get("bondedNeighbors") is True
        or bonds.get("families")
        or bonds.get("relations")
    )


def to_backend_bond_cutoffs(spec: Mapping[str, Any]) -> dict[str, dict[str, float]]:
    return {
        key: {"min": bounds["minAngstrom"], "max": bounds["maxAngstrom"]}
        for key, bounds in spec.get("bonding", {}).get("cutoffs", {}).items()
    }
