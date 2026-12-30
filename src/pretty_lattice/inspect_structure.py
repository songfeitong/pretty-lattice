from __future__ import annotations

import hashlib
import math
from pathlib import Path
from typing import Any

from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table

from pretty_lattice.figure_spec import (
    BOND_ALGORITHMS,
    COLOR_SCHEMES,
    MATERIAL_PRESETS,
)
from pretty_lattice.structures.preview_limits import DEFAULT_PREVIEW_LIMITS
from pretty_lattice.structures.readers import StructureReadError, read_structure_bytes
from pretty_lattice.structures.scene_builder import (
    ConnectivityMode,
    SceneBuildOptions,
    build_scene_spec,
)
from pretty_lattice.structures.schema import (
    LARGE_STRUCTURE_ATOM_COUNT,
    BondSpec,
    SceneSpec,
    classify_structure_size,
    normalize_bond_algorithm,
)
from pretty_lattice.structures.summary import DEFAULT_SYMPREC, has_valid_3d_periodic_cell

INSPECT_SCHEMA_VERSION = 1
_LAYERED_ASPECT_RATIO_THRESHOLD = 1.8


def inspect_structure_file(
    path: str | Path,
    *,
    include_connectivity: bool = False,
    bond_algorithm: str | None = None,
    include_sites: bool = False,
    include_bonds: bool = False,
    symprec: float = DEFAULT_SYMPREC,
) -> dict[str, Any]:
    """Inspect a crystal structure file locally without starting an HTTP server."""
    if isinstance(symprec, bool) or not math.isfinite(symprec) or symprec <= 0:
        raise ValueError("symprec must be a finite positive number.")

    normalized_algorithm = normalize_bond_algorithm(bond_algorithm)
    structure_path = Path(path)
    if not structure_path.exists():
        raise StructureReadError(f"Structure file not found: {structure_path}")
    if not structure_path.is_file():
        raise StructureReadError(f"Structure path is not a file: {structure_path}")

    try:
        raw_bytes = structure_path.read_bytes()
    except OSError as exc:
        raise StructureReadError(f"Could not read structure file {structure_path}: {exc}") from exc

    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    structure = read_structure_bytes(raw_bytes, filename=structure_path.name)
    periodic = [bool(flag) for flag in structure.pbc]
    valid_3d_cell = has_valid_3d_periodic_cell(structure)

    connectivity_mode: ConnectivityMode = "always" if include_connectivity else "auto"
    scene = build_scene_spec(
        structure,
        options=SceneBuildOptions(
            bond_algorithm=normalized_algorithm,
            connectivity=connectivity_mode,
            include_polyhedra=True,
            limits=DEFAULT_PREVIEW_LIMITS,
            symprec=float(symprec),
        ),
    )

    if not structure.is_ordered:
        for warning in scene.get("warnings", []):
            if warning["code"] == "bond-analysis-failed":
                warning["message"] = (
                    "Automatic bonding is undefined for disordered sites. "
                    "Use Scene.from_structure(path, bonding=None) in the Python SDK "
                    "to display all sites."
                )

    return _build_inspection_report(
        scene=scene,
        source_name=structure_path.name,
        source_sha256=source_sha256,
        periodic=periodic,
        valid_3d_cell=valid_3d_cell,
        symprec=float(symprec),
        include_sites=include_sites,
        include_bonds=include_bonds,
    )


def _build_inspection_report(
    *,
    scene: SceneSpec,
    source_name: str,
    source_sha256: str,
    periodic: list[bool],
    valid_3d_cell: bool,
    symprec: float,
    include_sites: bool,
    include_bonds: bool,
) -> dict[str, Any]:
    summary = scene["summary"]
    atom_count = int(summary["atomCount"])
    size_tier = classify_structure_size(atom_count)
    warnings = list(scene.get("warnings", []))
    warning_codes = {warning["code"] for warning in warnings}

    symmetry_raw = summary["symmetry"]
    symmetry_available = bool(symmetry_raw["available"])
    if symmetry_available:
        symmetry_reason: str | None = None
    elif atom_count >= LARGE_STRUCTURE_ATOM_COUNT:
        symmetry_reason = "skipped-large-structure"
    else:
        symmetry_reason = "unavailable"

    symmetry_section = {
        "available": symmetry_available,
        "spaceGroup": symmetry_raw["spaceGroup"],
        "spaceGroupNumber": symmetry_raw["spaceGroupNumber"],
        "pointGroup": symmetry_raw["pointGroup"],
        "crystalSystem": symmetry_raw["crystalSystem"],
        "latticeSystem": symmetry_raw["latticeSystem"],
        "symprec": symprec,
        "reason": symmetry_reason,
    }

    if scene["connectivity"] == "deferred":
        connectivity_status = "deferred"
    elif not valid_3d_cell or "bond-analysis-failed" in warning_codes:
        connectivity_status = "unavailable"
    else:
        connectivity_status = "ready"

    unique_bonds = (
        _deduplicate_bond_relations(scene["bonds"]) if connectivity_status == "ready" else []
    )
    if connectivity_status == "ready":
        relation_counts_by_family: dict[str, int] = {}
        for bond in unique_bonds:
            family_key = bond["familyKey"]
            relation_counts_by_family[family_key] = relation_counts_by_family.get(family_key, 0) + 1

        bond_families = [
            {
                "key": family["key"],
                "elements": list(family["elements"]),
                "minLength": family["minLength"],
                "maxLength": family["maxLength"],
                "relationCount": relation_counts_by_family.get(family["key"], 0),
            }
            for family in scene["bondFamilies"]
        ]
        connectivity_section: dict[str, Any] = {
            "status": "ready",
            "algorithm": scene["bondAlgorithm"],
            "bondCount": len(scene["bonds"]),
            "bondRelationCount": len(unique_bonds),
            "bondFamilies": bond_families,
        }
    else:
        connectivity_section = {
            "status": connectivity_status,
            "algorithm": scene["bondAlgorithm"],
            "bondCount": None,
            "bondRelationCount": None,
            "bondFamilies": [],
        }

    polyhedra_section = _build_polyhedra_section(
        scene=scene,
        connectivity_status=connectivity_status,
        warning_codes=warning_codes,
    )

    views_section = _build_view_suggestions(
        crystal_system=symmetry_raw["crystalSystem"],
        parameters=summary["parameters"],
    )

    report: dict[str, Any] = {
        "version": INSPECT_SCHEMA_VERSION,
        "source": {
            "name": source_name,
            "sha256": source_sha256,
        },
        "structure": {
            "formula": summary["formula"],
            "atomCount": atom_count,
            "elementCounts": dict(summary["elementCounts"]),
            "sizeTier": size_tier,
            "periodic": periodic,
        },
        "lattice": {
            "lengthUnit": "angstrom",
            "angleUnit": "degree",
            "parameters": dict(summary["parameters"]),
            "vectors": [list(vector) for vector in scene["cell"]["vectors"]],
        },
        "symmetry": symmetry_section,
        "connectivity": connectivity_section,
        "polyhedra": polyhedra_section,
        "views": views_section,
        "capabilities": {
            "materialPresets": list(MATERIAL_PRESETS),
            "colorSchemes": list(COLOR_SCHEMES),
            "bondAlgorithms": list(BOND_ALGORITHMS),
        },
        "warnings": warnings,
    }

    if include_sites:
        canonical_sites = sorted(
            (atom for atom in scene["atoms"] if not atom["isPeriodicImage"]),
            key=lambda atom: atom["siteIndex"],
        )
        report["sites"] = [
            {
                "siteId": atom["siteId"],
                "siteIndex": atom["siteIndex"],
                "element": atom["element"],
                "fractionalPosition": list(atom["fractionalPosition"]),
                "position": list(atom["position"]),
            }
            for atom in canonical_sites
        ]

    if include_bonds:
        atoms = scene["atoms"]
        report["bonds"] = [
            {
                "relationId": bond["relationId"],
                "familyKey": bond["familyKey"],
                "elements": [
                    atoms[bond["startAtomIndex"]]["element"],
                    atoms[bond["endAtomIndex"]]["element"],
                ],
                "length": bond["length"],
                "startSiteId": bond["startSiteId"],
                "endSiteId": bond["endSiteId"],
            }
            for bond in unique_bonds
        ]

    return report


def _deduplicate_bond_relations(bonds: list[BondSpec]) -> list[BondSpec]:
    seen: set[str] = set()
    unique: list[BondSpec] = []
    for bond in bonds:
        relation_id = bond["relationId"]
        if relation_id in seen:
            continue
        seen.add(relation_id)
        unique.append(bond)
    return unique


def _build_polyhedra_section(
    *,
    scene: SceneSpec,
    connectivity_status: str,
    warning_codes: set[str],
) -> dict[str, Any]:
    if connectivity_status == "deferred":
        return {
            "status": "deferred",
            "centerElements": [],
            "canonicalCenterCount": None,
        }
    if connectivity_status == "unavailable" or "polyhedra-analysis-failed" in warning_codes:
        return {
            "status": "unavailable",
            "centerElements": [],
            "canonicalCenterCount": None,
        }

    atoms = scene["atoms"]
    canonical_center_site_indices: set[int] = set()
    center_elements: list[str] = []
    seen_elements: set[str] = set()

    for polyhedron in scene["polyhedra"]:
        center_atom = atoms[polyhedron["centerAtomIndex"]]
        element = center_atom["element"]
        if not center_atom["isPeriodicImage"]:
            canonical_center_site_indices.add(center_atom["siteIndex"])
        if element not in seen_elements:
            seen_elements.add(element)
            center_elements.append(element)

    return {
        "status": "ready",
        "centerElements": center_elements,
        "canonicalCenterCount": len(canonical_center_site_indices),
    }


def _build_view_suggestions(
    *,
    crystal_system: str | None,
    parameters: dict[str, Any],
) -> dict[str, Any]:
    a = float(parameters.get("a", 0.0))
    b = float(parameters.get("b", 0.0))
    c = float(parameters.get("c", 0.0))
    lengths = [length for length in (a, b, c) if length > 0]
    layered = len(lengths) == 3 and (max(lengths) / min(lengths)) >= _LAYERED_ASPECT_RATIO_THRESHOLD
    system = (crystal_system or "").lower()

    suggestions: list[dict[str, Any]] = []
    if system == "cubic":
        suggestions.extend(
            [
                {
                    "label": "Along [0 0 1]",
                    "camera": {"view": [0, 0, 1]},
                    "reason": "Primary cubic axis",
                },
                {
                    "label": "Along [1 1 0]",
                    "camera": {"view": [1, 1, 0]},
                    "reason": "Face-diagonal channel view",
                },
                {
                    "label": "Along [1 1 1]",
                    "camera": {"view": [1, 1, 1]},
                    "reason": "Three-fold body-diagonal view",
                },
            ]
        )
    elif system in {"hexagonal", "trigonal"}:
        suggestions.extend(
            [
                {
                    "label": "Along [0 0 1]",
                    "camera": {"view": [0, 0, 1]},
                    "reason": "Unique c-axis view",
                },
                {
                    "label": "Along [1 0 0]",
                    "camera": {"view": [1, 0, 0]},
                    "reason": "In-plane a-axis view",
                },
                {
                    "label": "Along [1 1 0]",
                    "camera": {"view": [1, 1, 0]},
                    "reason": "In-plane [1 1 0] view",
                },
                {
                    "label": "Basal plane (0 0 1)",
                    "camera": {"plane": [0, 0, 1]},
                    "reason": "Normal to hexagonal/trigonal basal layers",
                },
            ]
        )
    elif system == "tetragonal":
        suggestions.extend(
            [
                {
                    "label": "Along [0 0 1]",
                    "camera": {"view": [0, 0, 1]},
                    "reason": "Unique c-axis view",
                },
                {
                    "label": "Along [1 0 0]",
                    "camera": {"view": [1, 0, 0]},
                    "reason": "Lateral a-axis view",
                },
                {
                    "label": "Along [1 1 0]",
                    "camera": {"view": [1, 1, 0]},
                    "reason": "Diagonal view across c-axis",
                },
            ]
        )
        if layered:
            suggestions.append(
                {
                    "label": "Basal plane (0 0 1)",
                    "camera": {"plane": [0, 0, 1]},
                    "reason": "Layered stacking plane normal",
                }
            )
    elif system == "orthorhombic":
        suggestions.extend(
            [
                {"label": "Along [1 0 0]", "camera": {"view": [1, 0, 0]}, "reason": "a-axis view"},
                {"label": "Along [0 1 0]", "camera": {"view": [0, 1, 0]}, "reason": "b-axis view"},
                {"label": "Along [0 0 1]", "camera": {"view": [0, 0, 1]}, "reason": "c-axis view"},
            ]
        )
        if layered:
            suggestions.append(_layered_plane_suggestion(a, b, c))
    else:
        # Monoclinic, triclinic, or unavailable symmetry: axes + basal plane normal.
        suggestions.extend(
            [
                {"label": "Along [1 0 0]", "camera": {"view": [1, 0, 0]}, "reason": "a-axis view"},
                {"label": "Along [0 1 0]", "camera": {"view": [0, 1, 0]}, "reason": "b-axis view"},
                {"label": "Along [0 0 1]", "camera": {"view": [0, 0, 1]}, "reason": "c-axis view"},
                {
                    "label": "Basal plane (0 0 1)",
                    "camera": {"plane": [0, 0, 1]},
                    "reason": "Reciprocal normal to (0 0 1) basal plane",
                },
            ]
        )
        if layered:
            layered_plane = _layered_plane_suggestion(a, b, c)
            if layered_plane["camera"] != {"plane": [0, 0, 1]}:
                suggestions.append(layered_plane)

    return {
        "default": "standard",
        "suggestions": suggestions,
    }


def _layered_plane_suggestion(a: float, b: float, c: float) -> dict[str, Any]:
    if a >= b and a >= c:
        return {
            "label": "Basal plane (1 0 0)",
            "camera": {"plane": [1, 0, 0]},
            "reason": "Normal to elongated a-axis stacking",
        }
    if b >= a and b >= c:
        return {
            "label": "Basal plane (0 1 0)",
            "camera": {"plane": [0, 1, 0]},
            "reason": "Normal to elongated b-axis stacking",
        }
    return {
        "label": "Basal plane (0 0 1)",
        "camera": {"plane": [0, 0, 1]},
        "reason": "Normal to elongated c-axis stacking",
    }


def render_inspection_rich(report: dict[str, Any], console: Console | None = None) -> None:
    """Render a concise human-readable Rich summary of an inspection report."""
    out = console or Console()
    source = report["source"]
    structure = report["structure"]
    lattice = report["lattice"]
    params = lattice["parameters"]
    symmetry = report["symmetry"]
    connectivity = report["connectivity"]
    polyhedra = report["polyhedra"]

    elements_summary = ", ".join(
        f"{element}: {count}" for element, count in structure["elementCounts"].items()
    )

    summary_table = Table(show_header=False, box=None, padding=(0, 1))
    summary_table.add_column("Field", style="bold cyan", no_wrap=True)
    summary_table.add_column("Value")
    summary_table.add_row("Source", f"{source['name']} ({source['sha256'][:12]}...)")
    summary_table.add_row(
        "Structure",
        (
            f"{structure['formula']}  |  {structure['atomCount']} atoms "
            f"({structure['sizeTier']})  |  {elements_summary}"
        ),
    )
    summary_table.add_row(
        "Lattice",
        (
            f"a={params['a']:.3f} Å, b={params['b']:.3f} Å, c={params['c']:.3f} Å  |  "
            f"α={params['alpha']:.2f}°, β={params['beta']:.2f}°, γ={params['gamma']:.2f}°  |  "
            f"V={params['volume']:.2f} Å³"
        ),
    )
    if symmetry["available"]:
        sym_text = (
            f"{symmetry['spaceGroup']} (#{symmetry['spaceGroupNumber']}), "
            f"point group {symmetry['pointGroup']}, {symmetry['crystalSystem']}"
        )
    else:
        sym_text = f"unavailable ({symmetry['reason']})"
    summary_table.add_row("Symmetry", sym_text)

    if connectivity["status"] == "ready":
        conn_text = (
            f"ready ({connectivity['algorithm']}): "
            f"{connectivity['bondRelationCount']} relations ({connectivity['bondCount']} instances)"
        )
    else:
        conn_text = f"{connectivity['status']} ({connectivity['algorithm']})"
    summary_table.add_row("Connectivity", conn_text)

    if polyhedra["status"] == "ready":
        centers = ", ".join(polyhedra["centerElements"]) or "none"
        poly_text = f"ready: {polyhedra['canonicalCenterCount']} canonical centers ({centers})"
    else:
        poly_text = polyhedra["status"]
    summary_table.add_row("Polyhedra", poly_text)

    out.print(
        Panel.fit(
            summary_table,
            title=f"[bold]{structure['formula']}[/bold]",
            box=box.ROUNDED,
            border_style="dim",
        )
    )

    if connectivity["bondFamilies"]:
        fam_table = Table(title="Bond Families", box=box.SIMPLE)
        fam_table.add_column("Family", style="bold")
        fam_table.add_column("Min (Å)", justify="right")
        fam_table.add_column("Max (Å)", justify="right")
        fam_table.add_column("Relations", justify="right")
        for family in connectivity["bondFamilies"]:
            min_str = f"{family['minLength']:.3f}" if family["minLength"] is not None else "-"
            max_str = f"{family['maxLength']:.3f}" if family["maxLength"] is not None else "-"
            fam_table.add_row(
                family["key"],
                min_str,
                max_str,
                str(family.get("relationCount", "-")),
            )
        out.print(fam_table)

    if "sites" in report:
        sites_table = Table(title="Canonical Sites", box=box.SIMPLE)
        sites_table.add_column("Site ID", style="bold")
        sites_table.add_column("Element")
        sites_table.add_column("Fractional")
        for site in report["sites"]:
            frac = ", ".join(f"{coord:.4f}" for coord in site["fractionalPosition"])
            sites_table.add_row(site["siteId"], site["element"], f"[{frac}]")
        out.print(sites_table)

    if "bonds" in report:
        bonds_table = Table(title="Bond Relations", box=box.SIMPLE)
        bonds_table.add_column("Relation ID", style="bold")
        bonds_table.add_column("Family")
        bonds_table.add_column("Length (Å)", justify="right")
        for bond in report["bonds"]:
            bonds_table.add_row(bond["relationId"], bond["familyKey"], f"{bond['length']:.3f}")
        out.print(bonds_table)

    if report["warnings"]:
        for warning in report["warnings"]:
            out.print(f"[yellow]Warning ({warning['code']}):[/yellow] {warning['message']}")
