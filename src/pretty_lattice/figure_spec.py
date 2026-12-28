from __future__ import annotations

import copy
import json
import math
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    ValidationError,
    field_validator,
    model_validator,
)
from pydantic.json_schema import GenerateJsonSchema, JsonSchemaValue
from pydantic_core import CoreSchema

from pretty_lattice.structures.contract import (
    BOND_ALGORITHM_LABELS,
    BOND_FAMILY_KEY_SEPARATOR,
    BondAlgorithm,
)

FIGURE_SPEC_VERSION: Literal[1] = 1

# Keep synced with web/src/data/{material-presets,colormaps}/catalog.json.
MATERIAL_PRESETS: tuple[str, ...] = (
    "modern-matte",
    "classic-matte",
    "glossy",
    "metallic",
    "2-5d",
    "2d",
)
MaterialPreset = Literal[
    "modern-matte",
    "classic-matte",
    "glossy",
    "metallic",
    "2-5d",
    "2d",
]

COLOR_SCHEMES: tuple[str, ...] = (
    "vesta-soft",
    "vesta",
    "jmol-soft",
    "jmol",
)
ColorScheme = Literal["vesta-soft", "vesta", "jmol-soft", "jmol"]

BOND_ALGORITHMS: tuple[BondAlgorithm, ...] = tuple(BOND_ALGORITHM_LABELS.keys())

EXPORT_BACKGROUNDS: tuple[str, ...] = ("white", "black", "transparent")
ExportBackground = Literal["white", "black", "transparent"]

EXPORT_FORMATS: tuple[str, ...] = ("png", "jpg", "pdf")
ExportFormat = Literal["png", "jpg", "pdf"]

EXPORT_SUPERSAMPLING_VALUES: tuple[int, ...] = (1, 2, 4)
ExportSupersampling = Literal[1, 2, 4]

MESH_QUALITIES: tuple[str, ...] = ("low", "medium", "high", "xhigh")
MeshQuality = Literal["low", "medium", "high", "xhigh"]

ATOM_RADIUS_MODELS: tuple[str, ...] = ("uniform", "atomic", "vdw", "ionic")
AtomRadiusModel = Literal["uniform", "atomic", "vdw", "ionic"]

BOND_COLOR_MODES: tuple[str, ...] = ("bicolor", "unicolor")
BondColorMode = Literal["bicolor", "unicolor"]

UNIT_CELL_LINE_STYLES: tuple[str, ...] = ("solid", "dashed")
UnitCellLineStyle = Literal["solid", "dashed"]

CAMERA_SCREEN_DIRECTIONS: tuple[str, ...] = ("right", "upward", "outward")
CameraScreenDirection = Literal["right", "upward", "outward"]

CAMERA_BASES: tuple[str, ...] = ("direct", "reciprocal")
CameraBasis = Literal["direct", "reciprocal"]

_HEX_COLOR_PATTERN = r"^#[0-9a-fA-F]{6}$"
_SHA256_PATTERN = r"^[0-9a-fA-F]{64}$"
_NON_ZERO_VECTOR_EPSILON = 1e-10


def _reject_bool_for_int(value: Any) -> Any:
    if isinstance(value, bool):
        raise ValueError("Expected an integer, got a boolean.")
    return value


def _require_true_bool(value: Any) -> Any:
    if not isinstance(value, bool) or value is not True:
        raise ValueError("Expected boolean true.")
    return value


def _validate_non_empty_str(value: str) -> str:
    if not value.strip():
        raise ValueError("Value must be a non-empty string.")
    return value


def _coerce_vector3_sequence(value: Any) -> Any:
    if isinstance(value, list):
        return tuple(value)
    return value


def _validate_non_zero_vector3(value: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = value
    if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
        raise ValueError("Vector components must be finite numbers.")
    if max(abs(x), abs(y), abs(z)) < _NON_ZERO_VECTOR_EPSILON:
        raise ValueError("Vector must be non-zero.")
    return value


def _parse_bond_family_pair(key: str) -> tuple[str, str]:
    parts = key.split(BOND_FAMILY_KEY_SEPARATOR)
    if len(parts) != 2 or not parts[0].strip() or not parts[1].strip():
        raise ValueError(
            f"Bond family key '{key}' must have the form "
            f"'ElementA{BOND_FAMILY_KEY_SEPARATOR}ElementB'."
        )
    if parts[0] != parts[0].strip() or parts[1] != parts[1].strip():
        raise ValueError(
            f"Bond family key '{key}' must not contain leading or trailing whitespace."
        )
    return (parts[0], parts[1])


def _canonical_unordered_pair(key: str) -> tuple[str, str]:
    left, right = _parse_bond_family_pair(key)
    return (left, right) if left <= right else (right, left)


def _validate_bond_family_mapping(mapping: Mapping[str, Any]) -> None:
    seen_pairs: dict[tuple[str, str], str] = {}
    for key in mapping:
        canonical = _canonical_unordered_pair(key)
        existing = seen_pairs.get(canonical)
        if existing is not None:
            raise ValueError(
                f"Duplicate unordered bond family pair '{key}' conflicts with '{existing}'."
            )
        seen_pairs[canonical] = key


StrictFloat = Annotated[float, Field(strict=True)]
NonEmptyStr = Annotated[StrictStr, AfterValidator(_validate_non_empty_str)]
HexColor = Annotated[
    StrictStr,
    Field(
        pattern=_HEX_COLOR_PATTERN,
        description="Hex RGB color string in #RRGGBB format (for example '#3b82f6').",
    ),
]
StrictVersion1 = Annotated[
    Literal[1],
    BeforeValidator(_reject_bool_for_int),
]
StrictLiteralTrue = Annotated[
    Literal[True],
    BeforeValidator(_require_true_bool),
]
StrictExportSupersampling = Annotated[
    ExportSupersampling,
    BeforeValidator(_reject_bool_for_int),
]
NonZeroVector3 = Annotated[
    tuple[StrictFloat, StrictFloat, StrictFloat],
    BeforeValidator(_coerce_vector3_sequence),
    AfterValidator(_validate_non_zero_vector3),
]


class FigureSpecValidationError(ValueError):
    """Raised when a FigureSpec payload or file fails schema or semantic validation."""

    def __init__(self, message: str, *, errors: list[dict[str, str]] | None = None) -> None:
        super().__init__(message)
        self.errors: list[dict[str, str]] = errors or []


class _StrictFigureModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    @field_validator("*", mode="before")
    @classmethod
    def _reject_explicit_null(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("Null values are not allowed; omit optional fields instead.")
        return value


class FigureSourceSpec(_StrictFigureModel):
    sha256: Annotated[
        StrictStr,
        Field(
            pattern=_SHA256_PATTERN,
            description="Expected SHA-256 hex digest of the source structure file.",
        ),
    ]


class BondCutoffRangeSpec(_StrictFigureModel):
    min: Annotated[
        StrictFloat,
        Field(
            ge=0.0,
            description="Minimum bond length in Angstroms (must satisfy 0 <= min < max).",
        ),
    ]
    max: Annotated[
        StrictFloat,
        Field(
            gt=0.0,
            description="Maximum bond length in Angstroms (must satisfy 0 <= min < max).",
        ),
    ]

    @model_validator(mode="after")
    def _validate_bounds(self) -> BondCutoffRangeSpec:
        if self.min >= self.max:
            raise ValueError("Bond cutoff must satisfy 0 <= min < max.")
        return self


class FigureBondingSpec(_StrictFigureModel):
    algorithm: Annotated[
        BondAlgorithm | None,
        Field(
            default=None,
            description="Bond perception algorithm.",
        ),
    ] = None
    cutoffs: Annotated[
        dict[StrictStr, BondCutoffRangeSpec] | None,
        Field(
            default=None,
            description=(
                "Per-bond-family cutoff overrides keyed by 'ElementA|ElementB'. "
                "Reversed duplicate pairs (for example both 'Ti|O' and 'O|Ti') are rejected."
            ),
        ),
    ] = None

    @field_validator("cutoffs")
    @classmethod
    def _validate_cutoffs(
        cls,
        value: dict[str, BondCutoffRangeSpec] | None,
    ) -> dict[str, BondCutoffRangeSpec] | None:
        if value is not None:
            _validate_bond_family_mapping(value)
        return value


class CrystalCameraStateSpec(_StrictFigureModel):
    direct: Annotated[
        NonZeroVector3,
        Field(description="Non-zero direct-lattice direction vector [u, v, w]."),
    ]
    reciprocal: Annotated[
        NonZeroVector3,
        Field(description="Non-zero reciprocal-lattice normal vector (h, k, l)."),
    ]
    primary: Annotated[
        CameraScreenDirection,
        Field(description="Screen direction bound to the primary lattice axis."),
    ]
    secondary: Annotated[
        CameraScreenDirection,
        Field(description="Screen direction bound to the secondary lattice axis."),
    ]
    primaryBasis: Annotated[
        CameraBasis | None,
        Field(
            default=None,
            description="Lattice basis ('direct' or 'reciprocal') used for the primary axis.",
        ),
    ] = None
    rollDegrees: Annotated[
        StrictFloat,
        Field(description="In-plane camera roll angle in degrees."),
    ]

    @model_validator(mode="after")
    def _validate_distinct_directions(self) -> CrystalCameraStateSpec:
        if self.primary == self.secondary:
            raise ValueError("Camera state primary and secondary screen directions must differ.")
        return self


class FigureCameraSpec(_StrictFigureModel):
    standard: Annotated[
        StrictLiteralTrue | None,
        Field(
            default=None,
            description="Reset to the crystallographic standard orientation.",
        ),
    ] = None
    view: Annotated[
        NonZeroVector3 | None,
        Field(
            default=None,
            description="Direct-lattice viewing direction [u, v, w] pointing toward the viewer.",
        ),
    ] = None
    plane: Annotated[
        NonZeroVector3 | None,
        Field(
            default=None,
            description="Reciprocal-lattice plane normal (h, k, l) pointing toward the viewer.",
        ),
    ] = None
    roll: Annotated[
        StrictFloat | None,
        Field(
            default=None,
            description=(
                "Additional in-plane roll angle in degrees "
                "(applied on top of standard, view, or plane)."
            ),
        ),
    ] = None
    state: Annotated[
        CrystalCameraStateSpec | None,
        Field(
            default=None,
            description=(
                "Exact lossless crystallographic camera state. Mutually exclusive with "
                "'standard', 'view', 'plane', and 'roll'."
            ),
        ),
    ] = None

    @model_validator(mode="after")
    def _validate_mutual_exclusivity(self) -> FigureCameraSpec:
        shorthands = [
            name
            for name, value in (
                ("standard", self.standard),
                ("view", self.view),
                ("plane", self.plane),
            )
            if value is not None
        ]
        if self.state is not None:
            conflicts = [*shorthands]
            if self.roll is not None:
                conflicts.append("roll")
            if conflicts:
                joined = ", ".join(f"'{name}'" for name in conflicts)
                raise ValueError(f"Camera 'state' cannot be combined with {joined}.")
        elif len(shorthands) > 1:
            joined = ", ".join(f"'{name}'" for name in shorthands)
            raise ValueError(f"Camera shorthand options {joined} are mutually exclusive.")
        return self


class FigureVisibilitySpec(_StrictFigureModel):
    atoms: Annotated[StrictBool | None, Field(default=None, description="Show atoms.")] = None
    unitCell: Annotated[
        StrictBool | None,
        Field(default=None, description="Show the unit-cell wireframe."),
    ] = None
    bonds: Annotated[StrictBool | None, Field(default=None, description="Show bonds.")] = None
    polyhedra: Annotated[
        StrictBool | None,
        Field(default=None, description="Show coordination polyhedra."),
    ] = None
    boundaryAtoms: Annotated[
        StrictBool | None,
        Field(default=None, description="Show periodic boundary image atoms."),
    ] = None
    oneHopBondedAtoms: Annotated[
        StrictBool | None,
        Field(default=None, description="Show periodic one-hop bonded image atoms."),
    ] = None


class FigureOpacitySpec(_StrictFigureModel):
    atoms: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Atom opacity percentage (0-100)."),
    ] = None
    unitCell: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Unit-cell opacity percentage (0-100)."),
    ] = None
    bonds: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Bond opacity percentage (0-100)."),
    ] = None
    polyhedra: Annotated[
        StrictFloat | None,
        Field(
            default=None,
            ge=0.0,
            le=100.0,
            description="Polyhedra opacity percentage (0-100).",
        ),
    ] = None


class StructureLineWidthSpec(_StrictFigureModel):
    unitCell: Annotated[
        StrictFloat | None,
        Field(
            default=None,
            ge=0.5,
            le=5.0,
            description="Unit-cell line width multiplier (0.5-5.0).",
        ),
    ] = None
    polyhedra: Annotated[
        StrictFloat | None,
        Field(
            default=None,
            ge=0.5,
            le=5.0,
            description="Polyhedron edge line width multiplier (0.5-5.0).",
        ),
    ] = None


class FigureDisplaySpec(_StrictFigureModel):
    visibility: Annotated[
        FigureVisibilitySpec | None,
        Field(default=None, description="Visibility toggles for structure components."),
    ] = None
    opacity: Annotated[
        FigureOpacitySpec | None,
        Field(default=None, description="Opacity overrides (0-100) for structure components."),
    ] = None
    showCrystalAxisLabels: Annotated[
        StrictBool | None,
        Field(default=None, description="Show crystal axis labels (a, b, c)."),
    ] = None
    unitCellLineStyle: Annotated[
        UnitCellLineStyle | None,
        Field(default=None, description="Line style for the unit-cell wireframe."),
    ] = None
    structureLineWidth: Annotated[
        StructureLineWidthSpec | None,
        Field(default=None, description="Line width multipliers for cell and polyhedron edges."),
    ] = None


class ElementOverrideSpec(_StrictFigureModel):
    visible: Annotated[
        StrictBool | None,
        Field(default=None, description="Element visibility."),
    ] = None
    opacity: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Element opacity percentage (0-100)."),
    ] = None
    radius: Annotated[
        StrictFloat | None,
        Field(default=None, gt=0.0, description="Explicit element sphere radius (> 0)."),
    ] = None


class AtomOverrideSpec(_StrictFigureModel):
    visible: Annotated[
        StrictBool | None,
        Field(default=None, description="Site visibility."),
    ] = None
    opacity: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Site opacity percentage (0-100)."),
    ] = None
    radius: Annotated[
        StrictFloat | None,
        Field(default=None, gt=0.0, description="Explicit site sphere radius (> 0)."),
    ] = None
    color: Annotated[
        HexColor | None,
        Field(default=None, description="Explicit site color in #RRGGBB format."),
    ] = None


class BondOverrideSpec(_StrictFigureModel):
    visible: Annotated[
        StrictBool | None,
        Field(default=None, description="Bond visibility."),
    ] = None
    opacity: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Bond opacity percentage (0-100)."),
    ] = None
    radius: Annotated[
        StrictFloat | None,
        Field(default=None, gt=0.0, description="Explicit bond cylinder radius (> 0)."),
    ] = None


class FigureStyleSpec(_StrictFigureModel):
    materialPreset: Annotated[
        MaterialPreset | None,
        Field(default=None, description="Shading/material preset identifier."),
    ] = None
    colorScheme: Annotated[
        ColorScheme | None,
        Field(default=None, description="Element color scheme identifier."),
    ] = None
    distinctSimilarColors: Annotated[
        StrictBool | None,
        Field(
            default=None,
            description="Automatically separate perceptually similar element colors.",
        ),
    ] = None
    elementColors: Annotated[
        dict[NonEmptyStr, HexColor] | None,
        Field(default=None, description="Per-element color overrides keyed by element symbol."),
    ] = None
    atomRadiusModel: Annotated[
        AtomRadiusModel | None,
        Field(default=None, description="Base atom radius model."),
    ] = None
    atomRadius: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Global atom radius scale (0-100)."),
    ] = None
    bondThickness: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=200.0, description="Global bond thickness scale (0-200)."),
    ] = None
    bondColorMode: Annotated[
        BondColorMode | None,
        Field(default=None, description="Bond coloring mode ('bicolor' or 'unicolor')."),
    ] = None
    bondUniformColor: Annotated[
        HexColor | None,
        Field(
            default=None,
            description="Uniform bond color (#RRGGBB) used when bondColorMode is 'unicolor'.",
        ),
    ] = None
    fogEnabled: Annotated[
        StrictBool | None,
        Field(default=None, description="Enable depth fog cueing."),
    ] = None
    fogAffectsUnitCell: Annotated[
        StrictBool | None,
        Field(default=None, description="Apply depth fog to unit-cell lines."),
    ] = None
    fogStart: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Depth fog start percentage (0-100)."),
    ] = None
    fogAmount: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.0, le=100.0, description="Depth fog strength percentage (0-100)."),
    ] = None
    elements: Annotated[
        dict[NonEmptyStr, ElementOverrideSpec] | None,
        Field(
            default=None,
            description="Per-element appearance overrides keyed by element symbol.",
        ),
    ] = None
    atoms: Annotated[
        dict[NonEmptyStr, AtomOverrideSpec] | None,
        Field(default=None, description="Per-site appearance overrides keyed by siteId."),
    ] = None
    bondFamilies: Annotated[
        dict[StrictStr, BondOverrideSpec] | None,
        Field(
            default=None,
            description=(
                "Per-bond-family overrides keyed by 'ElementA|ElementB'. "
                "Reversed duplicate pairs are rejected."
            ),
        ),
    ] = None
    bonds: Annotated[
        dict[NonEmptyStr, BondOverrideSpec] | None,
        Field(default=None, description="Per-bond-relation overrides keyed by relationId."),
    ] = None

    @field_validator("bondFamilies")
    @classmethod
    def _validate_bond_families(
        cls,
        value: dict[str, BondOverrideSpec] | None,
    ) -> dict[str, BondOverrideSpec] | None:
        if value is not None:
            _validate_bond_family_mapping(value)
        return value


class FigureLightingSpec(_StrictFigureModel):
    strength: Annotated[
        StrictFloat | None,
        Field(default=None, ge=0.5, le=2.0, description="Lighting intensity multiplier (0.5-2.0)."),
    ] = None


class FigureExportComponentsSpec(_StrictFigureModel):
    structure: Annotated[
        StrictBool | None,
        Field(default=None, description="Include the rendered crystal structure."),
    ] = None
    legend: Annotated[
        StrictBool | None,
        Field(default=None, description="Include the element color legend."),
    ] = None
    crystalAxes: Annotated[
        StrictBool | None,
        Field(default=None, description="Include the crystallographic axes inset."),
    ] = None

    @model_validator(mode="after")
    def _validate_not_all_disabled(self) -> FigureExportComponentsSpec:
        if self.structure is False and self.legend is False and self.crystalAxes is False:
            raise ValueError(
                "At least one export component ('structure', 'legend', or 'crystalAxes') "
                "must be enabled."
            )
        return self


class FigureExportSpec(_StrictFigureModel):
    legendLayout: Literal["horizontal", "vertical"] | None = None
    width: Annotated[
        StrictInt | None,
        Field(default=None, ge=64, le=6000, description="Export image width in pixels (64-6000)."),
    ] = None
    height: Annotated[
        StrictInt | None,
        Field(default=None, ge=64, le=6000, description="Export image height in pixels (64-6000)."),
    ] = None
    aspectRatioLocked: Annotated[
        StrictBool | None,
        Field(default=None, description="Lock export aspect ratio to the projected structure."),
    ] = None
    format: Annotated[
        ExportFormat | None,
        Field(default=None, description="Output file format."),
    ] = None
    background: Annotated[
        ExportBackground | None,
        Field(default=None, description="Export background style."),
    ] = None
    supersampling: Annotated[
        StrictExportSupersampling | None,
        Field(default=None, description="Supersampling factor (1, 2, or 4)."),
    ] = None
    meshQuality: Annotated[
        MeshQuality | None,
        Field(default=None, description="Export geometry mesh tessellation quality."),
    ] = None
    combineComponents: Annotated[
        StrictBool | None,
        Field(default=None, description="Composite selected export components into one image."),
    ] = None
    components: Annotated[
        FigureExportComponentsSpec | None,
        Field(default=None, description="Export component toggles."),
    ] = None

    @model_validator(mode="after")
    def _validate_format_background_compatibility(self) -> FigureExportSpec:
        if self.format == "jpg" and self.background == "transparent":
            raise ValueError(
                "JPG export cannot use a 'transparent' background. Use 'white' or 'black'."
            )
        return self


class FigureSpec(_StrictFigureModel):
    """Sparse, validated FigureSpec v1 document describing a Pretty Lattice figure."""

    version: Annotated[
        StrictVersion1,
        Field(
            default=FIGURE_SPEC_VERSION,
            description="FigureSpec schema version (must be 1).",
        ),
    ] = FIGURE_SPEC_VERSION
    source: Annotated[
        FigureSourceSpec | None,
        Field(default=None, description="Optional source structure integrity metadata."),
    ] = None
    bonding: Annotated[
        FigureBondingSpec | None,
        Field(default=None, description="Bond perception algorithm and family cutoff overrides."),
    ] = None
    camera: Annotated[
        FigureCameraSpec | None,
        Field(default=None, description="Crystallographic camera orientation specification."),
    ] = None
    display: Annotated[
        FigureDisplaySpec | None,
        Field(default=None, description="Component visibility, opacity, and line styling."),
    ] = None
    style: Annotated[
        FigureStyleSpec | None,
        Field(default=None, description="Materials, colormaps, radii, fog, and object overrides."),
    ] = None
    lighting: Annotated[
        FigureLightingSpec | None,
        Field(default=None, description="Scene lighting settings."),
    ] = None
    export: Annotated[
        FigureExportSpec | None,
        Field(default=None, description="Output dimensions, format, quality, and components."),
    ] = None


class _NoNullFigureSpecJsonSchema(GenerateJsonSchema):
    """Emit non-nullable optional property schemas so agents do not send null."""

    def nullable_schema(self, schema: CoreSchema) -> JsonSchemaValue:
        return self.generate_inner(schema["schema"])  # type: ignore[typeddict-item]

    def default_schema(self, schema: CoreSchema) -> JsonSchemaValue:
        result = super().default_schema(schema)
        if result.get("default") is None and "default" in result:
            result = {key: val for key, val in result.items() if key != "default"}
        return result


_LITERAL_ERROR_METADATA: dict[str, tuple[str, tuple[Any, ...]]] = {
    "/style/materialPreset": ("preset", MATERIAL_PRESETS),
    "/style/colorScheme": ("color scheme", COLOR_SCHEMES),
    "/bonding/algorithm": ("bond algorithm", BOND_ALGORITHMS),
    "/export/format": ("export format", EXPORT_FORMATS),
    "/export/background": ("export background", EXPORT_BACKGROUNDS),
    "/export/supersampling": ("supersampling factor", EXPORT_SUPERSAMPLING_VALUES),
    "/export/meshQuality": ("mesh quality", MESH_QUALITIES),
    "/style/atomRadiusModel": ("atom radius model", ATOM_RADIUS_MODELS),
    "/style/bondColorMode": ("bond color mode", BOND_COLOR_MODES),
    "/display/unitCellLineStyle": ("unit-cell line style", UNIT_CELL_LINE_STYLES),
}


def _json_pointer(loc: tuple[str | int, ...]) -> str:
    if not loc:
        return "/"
    escaped = [str(part).replace("~", "~0").replace("/", "~1") for part in loc]
    return "/" + "/".join(escaped)


def _format_pydantic_error(error: Mapping[str, Any]) -> tuple[str, str]:
    loc = tuple(error.get("loc", ()))
    pointer = _json_pointer(loc)
    error_type = str(error.get("type", ""))
    raw_msg = str(error.get("msg", "Invalid value."))

    if error_type == "literal_error":
        supplied = error.get("input")
        metadata = _LITERAL_ERROR_METADATA.get(pointer)
        if metadata is not None:
            label, choices = metadata
            available = ", ".join(str(choice) for choice in choices)
            return pointer, f"Unknown {label} {supplied!r}. Available: {available}."
        expected = error.get("ctx", {}).get("expected")
        if expected:
            return pointer, f"Invalid value {supplied!r}. Expected: {expected}."
    elif error_type == "extra_forbidden":
        field_name = loc[-1] if loc else ""
        return pointer, f"Unknown field {field_name!r} is not allowed."
    elif error_type == "value_error" and raw_msg.startswith("Value error, "):
        return pointer, raw_msg.removeprefix("Value error, ")

    return pointer, raw_msg


def _raise_validation_error(exc: ValidationError) -> None:
    formatted_errors: list[dict[str, str]] = []
    for err in exc.errors():
        pointer, detail = _format_pydantic_error(err)
        formatted_errors.append({"pointer": pointer, "message": detail})

    if len(formatted_errors) == 1:
        only = formatted_errors[0]
        message = f"Invalid FigureSpec at {only['pointer']}: {only['message']}"
    else:
        lines = [f"- {item['pointer']}: {item['message']}" for item in formatted_errors]
        message = "Invalid FigureSpec:\n" + "\n".join(lines)

    raise FigureSpecValidationError(message, errors=formatted_errors) from exc


def parse_figure_spec(data: Any) -> FigureSpec:
    """Parse and strictly validate a FigureSpec v1 mapping."""
    if isinstance(data, FigureSpec):
        return parse_figure_spec(dump_figure_spec(data))

    if not isinstance(data, Mapping):
        raise FigureSpecValidationError(
            "Invalid FigureSpec at /: Expected a JSON object.",
            errors=[{"pointer": "/", "message": "Expected a JSON object."}],
        )

    try:
        return FigureSpec.model_validate(dict(data))
    except ValidationError as exc:
        _raise_validation_error(exc)
        raise AssertionError("unreachable") from exc


def load_figure_spec(path: str | Path) -> FigureSpec:
    """Load and validate a FigureSpec v1 JSON file from disk."""
    spec_path = Path(path)
    try:
        raw_text = spec_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise FigureSpecValidationError(
            f"Could not read FigureSpec file {spec_path}: {exc}",
            errors=[{"pointer": "/", "message": str(exc)}],
        ) from exc

    try:
        payload = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise FigureSpecValidationError(
            f"Invalid JSON in FigureSpec file {spec_path} "
            f"at line {exc.lineno}, column {exc.colno}: {exc.msg}",
            errors=[{"pointer": "/", "message": exc.msg}],
        ) from exc

    return parse_figure_spec(payload)


def dump_figure_spec(spec: FigureSpec) -> dict[str, Any]:
    """Serialize a FigureSpec preserving sparse partial semantics (including false and 0)."""
    return spec.model_dump(mode="json", exclude_unset=True)


def figure_spec_json_schema() -> dict[str, Any]:
    """Return a rich machine-readable JSON Schema for FigureSpec v1."""
    schema = FigureSpec.model_json_schema(schema_generator=_NoNullFigureSpecJsonSchema)
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "Pretty Lattice FigureSpec v1"
    schema["description"] = (
        "Sparse, strictly validated figure specification for Pretty Lattice CLI and GUI workflows. "
        "Omit fields to inherit defaults; explicit null values and unknown properties are rejected."
    )
    schema["examples"] = [
        {
            "version": 1,
            "camera": {"view": [1, 1, 0], "roll": 15},
            "display": {
                "visibility": {"polyhedra": True, "unitCell": True},
                "unitCellLineStyle": "dashed",
            },
            "style": {
                "materialPreset": "modern-matte",
                "colorScheme": "vesta-soft",
                "elementColors": {"Ti": "#3b82f6"},
            },
            "export": {
                "width": 2000,
                "height": 2000,
                "format": "png",
                "background": "transparent",
                "supersampling": 2,
            },
        },
        {
            "version": 1,
            "bonding": {
                "algorithm": "crystal-nn",
                "cutoffs": {"Ti|O": {"min": 1.5, "max": 2.3}},
            },
            "camera": {"plane": [0, 0, 1]},
            "lighting": {"strength": 1.2},
        },
    ]
    return schema


_CAMERA_SHORTHAND_KEYS = frozenset({"standard", "view", "plane"})


def _merge_camera_dict(
    base_camera: dict[str, Any],
    override_camera: Mapping[str, Any],
) -> dict[str, Any]:
    merged = copy.deepcopy(base_camera)
    override_keys = set(override_camera.keys())

    if "state" in override_keys:
        for key in (*_CAMERA_SHORTHAND_KEYS, "roll"):
            merged.pop(key, None)
    elif override_keys & _CAMERA_SHORTHAND_KEYS:
        for key in (*_CAMERA_SHORTHAND_KEYS, "state"):
            merged.pop(key, None)
    elif "roll" in override_keys and "state" in merged and isinstance(merged["state"], dict):
        merged["state"]["rollDegrees"] = override_camera["roll"]
        for key, value in override_camera.items():
            if key != "roll":
                merged[key] = copy.deepcopy(value)
        return merged

    for key, value in override_camera.items():
        merged[key] = copy.deepcopy(value)
    return merged


def _merge_bond_family_dict(
    base_map: dict[str, Any],
    override_map: Mapping[str, Any],
) -> dict[str, Any]:
    merged = copy.deepcopy(base_map)
    for key, value in override_map.items():
        if isinstance(key, str):
            try:
                override_pair = _canonical_unordered_pair(key)
            except ValueError:
                override_pair = None
            if override_pair is not None:
                for existing_key in list(merged.keys()):
                    if existing_key == key:
                        continue
                    try:
                        if _canonical_unordered_pair(existing_key) == override_pair:
                            merged.pop(existing_key, None)
                    except ValueError:
                        continue
        if isinstance(value, Mapping) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge_dicts(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def _deep_merge_dicts(base: dict[str, Any], override: Mapping[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, Mapping) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge_dicts(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def merge_cli_overrides_into_spec(
    base_spec: FigureSpec | None,
    overrides: Mapping[str, Any],
) -> FigureSpec:
    """Merge explicit CLI overrides on top of an optional base FigureSpec and validate."""
    if not isinstance(overrides, Mapping):
        raise FigureSpecValidationError(
            "Invalid FigureSpec at /: Overrides must be a mapping.",
            errors=[{"pointer": "/", "message": "Overrides must be a mapping."}],
        )

    merged: dict[str, Any] = dump_figure_spec(base_spec) if base_spec is not None else {}

    for key, value in overrides.items():
        if (
            key == "camera"
            and isinstance(value, Mapping)
            and isinstance(merged.get("camera"), dict)
        ):
            merged["camera"] = _merge_camera_dict(merged["camera"], value)
        elif (
            key == "bonding"
            and isinstance(value, Mapping)
            and isinstance(merged.get("bonding"), dict)
        ):
            merged_bonding = copy.deepcopy(merged["bonding"])
            for bond_key, bond_val in value.items():
                if (
                    bond_key == "cutoffs"
                    and isinstance(bond_val, Mapping)
                    and isinstance(merged_bonding.get("cutoffs"), dict)
                ):
                    merged_bonding["cutoffs"] = _merge_bond_family_dict(
                        merged_bonding["cutoffs"], bond_val
                    )
                else:
                    merged_bonding[bond_key] = copy.deepcopy(bond_val)
            merged["bonding"] = merged_bonding
        elif (
            key == "style"
            and isinstance(value, Mapping)
            and isinstance(merged.get("style"), dict)
        ):
            merged_style = copy.deepcopy(merged["style"])
            for style_key, style_val in value.items():
                if (
                    style_key == "bondFamilies"
                    and isinstance(style_val, Mapping)
                    and isinstance(merged_style.get("bondFamilies"), dict)
                ):
                    merged_style["bondFamilies"] = _merge_bond_family_dict(
                        merged_style["bondFamilies"], style_val
                    )
                elif isinstance(style_val, Mapping) and isinstance(
                    merged_style.get(style_key), dict
                ):
                    merged_style[style_key] = _deep_merge_dicts(merged_style[style_key], style_val)
                else:
                    merged_style[style_key] = copy.deepcopy(style_val)
            merged["style"] = merged_style
        elif isinstance(value, Mapping) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge_dicts(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)

    return parse_figure_spec(merged)
