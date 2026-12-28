from __future__ import annotations

import json
from functools import cache
from importlib.resources import files
from types import MappingProxyType
from typing import Any, Literal, cast

BondAlgorithm = Literal["crystal-nn", "minimum-distance", "cut-off-dict"]
ImageReason = Literal["boundary", "bonded"]
VisibilityDependency = Literal["boundaryAtoms", "oneHopBondedAtoms"]


@cache
def load_scene_contract() -> MappingProxyType[str, Any]:
    raw = json.loads(files(__package__).joinpath("scene_contract.json").read_text(encoding="utf-8"))
    return MappingProxyType(raw)


SCENE_CONTRACT = load_scene_contract()

SCENE_CONTRACT_VERSION = int(SCENE_CONTRACT["version"])
BOND_FAMILY_KEY_SEPARATOR = str(SCENE_CONTRACT["bondFamilyKeySeparator"])
MEDIUM_STRUCTURE_ATOM_COUNT = int(SCENE_CONTRACT["structureSizeTiers"]["mediumFromAtomCount"])
LARGE_STRUCTURE_ATOM_COUNT = int(SCENE_CONTRACT["structureSizeTiers"]["largeFromAtomCount"])
MAX_STRUCTURE_UPLOAD_BYTES = int(SCENE_CONTRACT["previewLimits"]["maxUploadBytes"])
PREVIEW_LIMIT_ERROR_CODES = MappingProxyType(
    {key: str(value) for key, value in SCENE_CONTRACT["previewLimitErrorCodes"].items()}
)
DEFAULT_BOND_ALGORITHM = cast(BondAlgorithm, SCENE_CONTRACT["defaultBondAlgorithm"])
LARGE_STRUCTURE_BOND_ALGORITHM = cast(BondAlgorithm, SCENE_CONTRACT["largeStructureBondAlgorithm"])
BOND_ALGORITHM_LABELS: dict[BondAlgorithm, str] = {
    cast(BondAlgorithm, entry["value"]): str(entry["pythonLabel"])
    for entry in SCENE_CONTRACT["bondAlgorithms"]
}
BOND_ALGORITHM_ALIASES: dict[str, BondAlgorithm] = {
    str(alias): cast(BondAlgorithm, value)
    for alias, value in SCENE_CONTRACT["bondAlgorithmAliases"].items()
}
IMAGE_REASON_ORDER: tuple[ImageReason, ...] = tuple(
    cast(ImageReason, reason) for reason in SCENE_CONTRACT["imageReasons"]
)
VISIBILITY_DEPENDENCY_ORDER: tuple[VisibilityDependency, ...] = tuple(
    cast(VisibilityDependency, dependency)
    for dependency in SCENE_CONTRACT["visibilityDependencies"]
)
