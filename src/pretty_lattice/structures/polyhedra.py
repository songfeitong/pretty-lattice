from __future__ import annotations

import math
from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass

from pymatgen.core import Structure
from scipy.spatial import ConvexHull, QhullError

from pretty_lattice.structures.connectivity import ConnectivityResult
from pretty_lattice.structures.periodic_images import (
    AtomKey,
    AtomRecord,
    atom_record_cartesian_position,
    site_specie,
)
from pretty_lattice.structures.preview_limits import (
    DEFAULT_PREVIEW_LIMITS,
    PreviewLimits,
    enforce_scene_polyhedron_limit,
)
from pretty_lattice.structures.schema import PolyhedronSpec
from pretty_lattice.structures.visibility import (
    combined_visibility_dependency_groups_for_records,
    ordered_visibility_dependencies,
    ordered_visibility_dependency_groups,
)

PLANE_NORMAL_DOT_TOLERANCE = 1.0 - 1e-6
PLANE_DISTANCE_TOLERANCE = 1e-5
_DEGENERATE_AREA_TOLERANCE = 1e-12


def build_polyhedra(
    *,
    atom_index_by_key: dict[AtomKey, int],
    atom_records: dict[AtomKey, AtomRecord],
    cell_vectors: list[list[float]],
    connectivity: ConnectivityResult,
    structure: Structure,
    limits: PreviewLimits | None = DEFAULT_PREVIEW_LIMITS,
) -> list[PolyhedronSpec]:
    polyhedra: list[PolyhedronSpec] = []

    for source_key, connected_keys in connectivity.connections_by_source.items():
        center_atom = atom_records.get(source_key)
        if center_atom is None:
            continue

        drawn_connected_atoms, has_missing_connected_atom = _drawn_connected_atoms(
            atom_records, connected_keys
        )
        if has_missing_connected_atom or len(drawn_connected_atoms) <= 3:
            continue

        if not _is_crystal_toolkit_polyhedron_center(
            structure,
            center_site_index=source_key[0],
            connected_atoms=drawn_connected_atoms,
        ):
            continue

        hull_atoms = [center_atom, *(atom for _, atom in drawn_connected_atoms)]
        hull_keys = [
            source_key,
            *(target_key for target_key, _ in drawn_connected_atoms),
        ]
        try:
            hull_atom_indices = [atom_index_by_key[key] for key in hull_keys]
        except KeyError:
            continue
        positions = [
            atom_record_cartesian_position(atom, cell_vectors) for atom in hull_atoms
        ]
        faces = _polyhedron_faces_from_positions(positions)
        if not faces:
            continue

        if limits is not None and len(polyhedra) >= limits.max_scene_polyhedra:
            enforce_scene_polyhedron_limit(limits.max_scene_polyhedra + 1, limits=limits)

        visibility_dependency_groups = [
            dependency_group
            for dependency_group in combined_visibility_dependency_groups_for_records(
                [atom.visibility_dependency_groups for atom in hull_atoms]
            )
            if dependency_group
        ]
        visibility_dependencies = (
            set().union(*visibility_dependency_groups)
            if visibility_dependency_groups
            else set()
        )
        polyhedra.append(
            {
                "centerAtomIndex": hull_atom_indices[0],
                "hullAtomIndices": hull_atom_indices,
                "faces": faces,
                "visibilityDependencies": ordered_visibility_dependencies(
                    visibility_dependencies
                ),
                "visibilityDependencyGroups": ordered_visibility_dependency_groups(
                    visibility_dependency_groups
                ),
            }
        )

    return polyhedra


def _drawn_connected_atoms(
    atom_records: dict[AtomKey, AtomRecord],
    connected_keys: list[AtomKey],
) -> tuple[list[tuple[AtomKey, AtomRecord]], bool]:
    drawn_connected_atoms: list[tuple[AtomKey, AtomRecord]] = []
    seen_keys: set[AtomKey] = set()
    has_missing_connected_atom = False

    for target_key in connected_keys:
        target_atom = atom_records.get(target_key)
        if target_atom is None:
            has_missing_connected_atom = True
            continue

        if target_key in seen_keys:
            continue

        seen_keys.add(target_key)
        drawn_connected_atoms.append((target_key, target_atom))

    return drawn_connected_atoms, has_missing_connected_atom


def _is_crystal_toolkit_polyhedron_center(
    structure: Structure,
    *,
    center_site_index: int,
    connected_atoms: list[tuple[AtomKey, AtomRecord]],
) -> bool:
    center_specie = site_specie(structure[center_site_index])
    for target_key, _atom_record in connected_atoms:
        connected_specie = site_specie(structure[target_key[0]])
        try:
            if connected_specie < center_specie or connected_specie == center_specie:
                return False
        except TypeError:
            return False

    return True


@dataclass(frozen=True)
class _HullMesh:
    triangles: list[list[int]]
    faces: list[list[int]]


def _polyhedron_faces_from_positions(positions: list[list[float]]) -> list[list[int]]:
    mesh = _hull_from_positions(positions)
    return mesh.triangles if mesh else []


def _hull_from_positions(positions: list[list[float]]) -> _HullMesh | None:
    if len(positions) < 4:
        return None

    # Center coordinates locally so hull triangulation and plane tolerances are
    # translation-invariant across periodic images.
    centroid = _centroid(positions)
    centered_positions = [_subtract(position, centroid) for position in positions]

    try:
        hull = ConvexHull(centered_positions)
    except (QhullError, ValueError):
        return None

    raw_hull_triangles = _outward_hull_triangles(
        centered_positions,
        hull.simplices,
        hull_equations=hull.equations,
        drop_degenerate=False,
    )
    filtered_hull_triangles = _outward_hull_triangles(
        centered_positions,
        hull.simplices,
        hull_equations=hull.equations,
        drop_degenerate=True,
    )
    if not raw_hull_triangles:
        return None

    if filtered_hull_triangles:
        merged = _merge_coplanar_hull_faces(centered_positions, filtered_hull_triangles)
        if merged and _is_closed_oriented_manifold(merged.triangles):
            return merged
    if _is_closed_oriented_manifold(raw_hull_triangles):
        return _HullMesh(raw_hull_triangles, raw_hull_triangles)
    return None


def _outward_hull_triangles(
    centered_positions: list[list[float]],
    hull_simplices: Iterable[Iterable[int]],
    *,
    hull_equations: Iterable[Iterable[float]] | None = None,
    drop_degenerate: bool = True,
) -> list[list[int]]:
    origin = [0.0, 0.0, 0.0]
    triangles: list[list[int]] = []
    equations_list = list(hull_equations) if hull_equations is not None else None
    for idx, simplex in enumerate(hull_simplices):
        face_indices = [int(index) for index in simplex]
        if len(set(face_indices)) != 3:
            continue
        equation_normal = (
            [float(equations_list[idx][axis]) for axis in range(3)]
            if equations_list is not None
            else None
        )
        oriented = _outward_oriented_face(
            face_indices,
            hull_centroid=origin,
            positions=centered_positions,
            preferred_outward_normal=equation_normal,
        )
        face_positions = [centered_positions[index] for index in oriented]
        if drop_degenerate and _triangle_area(face_positions) <= _DEGENERATE_AREA_TOLERANCE:
            continue
        triangles.append(oriented)
    return triangles


def _merge_coplanar_hull_faces(
    centered_positions: list[list[float]],
    hull_triangles: list[list[int]],
) -> _HullMesh | None:
    origin = [0.0, 0.0, 0.0]
    normals: list[list[float]] = []
    offsets: list[float] = []
    areas: list[float] = []
    edge_to_triangles: dict[tuple[int, int], list[int]] = {}

    for triangle_index, triangle in enumerate(hull_triangles):
        face_positions = [centered_positions[index] for index in triangle]
        plane = _outward_facet_plane(face_positions, hull_centroid=origin)
        if plane is None:
            return None
        normal, offset = plane
        normals.append(normal)
        offsets.append(offset)
        areas.append(_triangle_area(face_positions))

        for edge_index in range(3):
            start = triangle[edge_index]
            end = triangle[(edge_index + 1) % 3]
            undirected_edge = (start, end) if start < end else (end, start)
            edge_to_triangles.setdefault(undirected_edge, []).append(triangle_index)

    # Seed connected components from largest facets first with coordinate tie-breakers
    # so clustering is stable across vertex permutations and periodic shifts.
    seed_order = sorted(
        range(len(hull_triangles)),
        key=lambda idx: (
            -round(areas[idx], 8),
            tuple(sorted(_position_key(centered_positions[v]) for v in hull_triangles[idx])),
        ),
    )

    visited: set[int] = set()
    triangles: list[list[int]] = []
    faces: list[list[int]] = []

    for seed_index in seed_order:
        if seed_index in visited:
            continue

        seed_normal = normals[seed_index]
        seed_offset = offsets[seed_index]
        seed_vertices = hull_triangles[seed_index]
        component: list[int] = [seed_index]
        visited.add(seed_index)
        queue: deque[int] = deque([seed_index])

        while queue:
            current = queue.popleft()
            current_triangle = hull_triangles[current]
            for edge_index in range(3):
                start = current_triangle[edge_index]
                end = current_triangle[(edge_index + 1) % 3]
                undirected_edge = (start, end) if start < end else (end, start)
                for neighbor in edge_to_triangles.get(undirected_edge, ()):
                    if neighbor in visited:
                        continue
                    if not _facets_are_coplanar(
                        centered_positions=centered_positions,
                        seed_normal=seed_normal,
                        seed_offset=seed_offset,
                        seed_vertices=seed_vertices,
                        candidate_normal=normals[neighbor],
                        candidate_offset=offsets[neighbor],
                        candidate_vertices=hull_triangles[neighbor],
                    ):
                        continue
                    visited.add(neighbor)
                    component.append(neighbor)
                    queue.append(neighbor)

        if len(component) == 1:
            triangles.append(hull_triangles[seed_index])
            faces.append(hull_triangles[seed_index])
            continue

        boundary_cycle = _cluster_boundary_cycle(
            centered_positions=centered_positions,
            triangles=[hull_triangles[idx] for idx in component],
        )
        if boundary_cycle is None:
            return None

        triangulated = _triangulate_coplanar_cycle(
            centered_positions=centered_positions,
            cycle=boundary_cycle,
            normal=seed_normal,
        )
        if triangulated is None:
            return None
        triangles.extend(triangulated)
        faces.append(boundary_cycle)

    return _HullMesh(triangles, faces)


def _facets_are_coplanar(
    *,
    centered_positions: list[list[float]],
    seed_normal: list[float],
    seed_offset: float,
    seed_vertices: list[int],
    candidate_normal: list[float],
    candidate_offset: float,
    candidate_vertices: list[int],
) -> bool:
    if _dot(candidate_normal, seed_normal) <= PLANE_NORMAL_DOT_TOLERANCE:
        return False
    if any(
        abs(_dot(seed_normal, centered_positions[vertex]) + seed_offset) > PLANE_DISTANCE_TOLERANCE
        for vertex in candidate_vertices
    ):
        return False
    if any(
        abs(_dot(candidate_normal, centered_positions[vertex]) + candidate_offset)
        > PLANE_DISTANCE_TOLERANCE
        for vertex in seed_vertices
    ):
        return False
    return True


def _cluster_boundary_cycle(
    *,
    centered_positions: list[list[float]],
    triangles: list[list[int]],
) -> list[int] | None:
    directed_edges: set[tuple[int, int]] = set()
    for triangle in triangles:
        for edge_index in range(3):
            edge = (triangle[edge_index], triangle[(edge_index + 1) % 3])
            if edge in directed_edges:
                return None
            directed_edges.add(edge)

    boundary_edges = [
        (start, end) for start, end in directed_edges if (end, start) not in directed_edges
    ]
    if len(boundary_edges) < 3:
        return None

    next_vertex: dict[int, int] = {}
    in_degree: dict[int, int] = {}
    for start, end in boundary_edges:
        if start in next_vertex:
            return None
        next_vertex[start] = end
        in_degree[end] = in_degree.get(end, 0) + 1

    if len(in_degree) != len(next_vertex) or any(count != 1 for count in in_degree.values()):
        return None

    start_vertex = min(
        next_vertex,
        key=lambda vertex: _position_key(centered_positions[vertex]),
    )
    cycle: list[int] = []
    current = start_vertex
    while len(cycle) < len(boundary_edges):
        cycle.append(current)
        current = next_vertex[current]
        if current == start_vertex:
            break

    if current != start_vertex or len(cycle) != len(boundary_edges):
        return None
    return cycle


def _triangulate_coplanar_cycle(
    *,
    centered_positions: list[list[float]],
    cycle: list[int],
    normal: list[float],
) -> list[list[int]] | None:
    if len(cycle) < 3:
        return None

    # Canonical fan from the minimum-coordinate boundary vertex whenever all
    # resulting triangles have positive outward area.
    anchor = cycle[0]
    fan_faces = [[anchor, cycle[index], cycle[index + 1]] for index in range(1, len(cycle) - 1)]
    if all(
        _oriented_area_along_normal(centered_positions, face, normal) > _DEGENERATE_AREA_TOLERANCE
        for face in fan_faces
    ):
        return fan_faces

    # Fall back to deterministic convex ear clipping when collinear boundary
    # vertices make the anchor fan degenerate.
    remaining = list(cycle)
    clipped_faces: list[list[int]] = []
    while len(remaining) > 3:
        clipped = False
        vertex_count = len(remaining)
        for index in range(vertex_count):
            prev_vertex = remaining[(index - 1) % vertex_count]
            curr_vertex = remaining[index]
            next_vertex = remaining[(index + 1) % vertex_count]
            candidate = [prev_vertex, curr_vertex, next_vertex]
            if (
                _oriented_area_along_normal(centered_positions, candidate, normal)
                > _DEGENERATE_AREA_TOLERANCE
            ):
                clipped_faces.append(candidate)
                remaining.pop(index)
                clipped = True
                break
        if not clipped:
            return None

    if (
        _oriented_area_along_normal(centered_positions, remaining, normal)
        <= _DEGENERATE_AREA_TOLERANCE
    ):
        return None
    clipped_faces.append(remaining)
    return clipped_faces


def _is_closed_oriented_manifold(faces: list[list[int]]) -> bool:
    if len(faces) < 4:
        return False
    directed_edges: set[tuple[int, int]] = set()
    for face in faces:
        if len(face) != 3 or len(set(face)) != 3:
            return False
        for edge_index in range(3):
            edge = (face[edge_index], face[(edge_index + 1) % 3])
            if edge in directed_edges:
                return False
            directed_edges.add(edge)
    return all((end, start) in directed_edges for start, end in directed_edges)


def _triangle_area(face_positions: list[list[float]]) -> float:
    return 0.5 * _norm(
        _cross(
            _subtract(face_positions[1], face_positions[0]),
            _subtract(face_positions[2], face_positions[0]),
        )
    )


def _oriented_area_along_normal(
    positions: list[list[float]],
    face_indices: list[int],
    normal: list[float],
) -> float:
    p0 = positions[face_indices[0]]
    p1 = positions[face_indices[1]]
    p2 = positions[face_indices[2]]
    return 0.5 * _dot(_cross(_subtract(p1, p0), _subtract(p2, p0)), normal)


def _outward_facet_plane(
    face_positions: list[list[float]],
    *,
    hull_centroid: list[float],
) -> tuple[list[float], float] | None:
    normal = _cross(
        _subtract(face_positions[1], face_positions[0]),
        _subtract(face_positions[2], face_positions[0]),
    )
    normal_length = _norm(normal)
    if math.isclose(normal_length, 0.0, abs_tol=1e-10):
        return None

    normal = [coordinate / normal_length for coordinate in normal]
    face_centroid = _centroid(face_positions)
    if _dot(normal, _subtract(face_centroid, hull_centroid)) < 0.0:
        normal = [-value for value in normal]
    offset = -_dot(normal, face_positions[0])
    return normal, offset


def _outward_oriented_face(
    face_indices: list[int],
    *,
    hull_centroid: list[float],
    positions: list[list[float]],
    preferred_outward_normal: list[float] | None = None,
) -> list[int]:
    face_positions = [positions[index] for index in face_indices]
    normal = _cross(
        _subtract(face_positions[1], face_positions[0]),
        _subtract(face_positions[2], face_positions[0]),
    )
    reference = (
        preferred_outward_normal
        if preferred_outward_normal is not None
        else _subtract(_centroid(face_positions), hull_centroid)
    )
    if _dot(normal, reference) < 0:
        return [face_indices[0], face_indices[2], face_indices[1]]

    return face_indices


def _centroid(positions: list[list[float]]) -> list[float]:
    return [
        sum(position[axis] for position in positions) / len(positions)
        for axis in range(3)
    ]


def _position_key(position: list[float]) -> tuple[float, float, float]:
    return (round(position[0], 8), round(position[1], 8), round(position[2], 8))


def _subtract(left: list[float], right: list[float]) -> list[float]:
    return [left[axis] - right[axis] for axis in range(3)]


def _dot(left: list[float], right: list[float]) -> float:
    return sum(left[axis] * right[axis] for axis in range(3))


def _cross(left: list[float], right: list[float]) -> list[float]:
    return [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]


def _norm(vector: list[float]) -> float:
    return math.sqrt(_dot(vector, vector))
