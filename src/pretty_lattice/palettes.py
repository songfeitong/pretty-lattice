"""Raw element styles from the package's shared JSON resources."""

import json
from collections.abc import Mapping
from functools import cache
from importlib.resources import files
from types import MappingProxyType


@cache
def load_palette(name: str = "vesta-soft") -> Mapping[str, str]:
    root = files("pretty_lattice.data") / "colormaps"
    catalog = json.loads((root / "catalog.json").read_text(encoding="utf-8"))
    for entry in catalog["colormaps"]:
        if entry["id"] == name.lower():
            resource = root / "presets" / entry["file"]
            return MappingProxyType(json.loads(resource.read_text(encoding="utf-8"))["elements"])
    raise ValueError(f"Unknown palette {name!r}.")


@cache
def load_radii() -> Mapping[str, Mapping[str, float]]:
    resource = files("pretty_lattice.data") / "element-radii.json"
    data = json.loads(resource.read_text(encoding="utf-8"))["elements"]
    return MappingProxyType({symbol: MappingProxyType(row) for symbol, row in data.items()})


def element_color(element: str, palette: str = "vesta-soft", *, fallback_color=None) -> str:
    colors = load_palette(palette)
    if element in colors:
        return colors[element]
    if fallback_color is not None:
        return fallback_color
    raise KeyError(f"No color for {element!r} in palette {palette!r}.")


def element_radius(element: str, model: str = "uniform", *, fallback_radius=None) -> float:
    radii = load_radii()
    if model not in radii["H"]:
        raise ValueError(f"Unknown radius model {model!r}.")
    if element in radii:
        return radii[element][model]
    if fallback_radius is not None:
        return fallback_radius
    raise KeyError(f"No radius for {element!r} in model {model!r}.")
