# CLI & `FigureSpec v1` (`prl`)

The GUI and `prl render` share the exact same Three.js crystal export pipeline.

## Core Commands

```bash
# Fast Python-only inspection (formula, lattice, symmetry, bondFamilies, polyhedra, views, sha256, capabilities)
prl inspect structure.cif --json
# Add --connectivity for >= 1024 atoms (deferred by default); --sites / --bonds to target individual objects

# Print the full FigureSpec v1 JSON Schema
prl schema

# Headless render with CLI flags + canonical recipe snapshot
prl render structure.cif \
  --view 1,1,0 --roll 0 \
  --material modern-matte --color-scheme vesta-soft \
  --polyhedra --legend --axes --combined \
  --bg white --width 2400 --fit \
  --write-spec fig1.json --json \
  -o fig1.png

# Re-render from a partial or full FigureSpec v1 JSON (partial specs merge onto defaults)
prl render structure.cif --spec fig1.json --json -o fig1.png

# Open structure + saved recipe in the interactive local browser GUI
prl structure.cif --spec fig1.json
```

## Key Flags & Rules

- **Camera**:
  - Direction flags are mutually exclusive: `--standard` (Naumann/VESTA view; clears inherited `view`/`plane`/`up`/`rollDegrees`), `--view u,v,w` (direct lattice `[u v w]`), `--plane h,k,l` (reciprocal lattice normal to `(h k l)`).
  - `--roll DEG` combines with any direction above (including `--standard --roll DEG`).
- **Appearance & bonding**:
  - `--material`: `modern-matte` (default), `classic-matte`, `glossy`, `metallic`, `2-5d`, `2d`.
  - `--color-scheme`: `vesta-soft` (default), `vesta`, `jmol-soft`, `jmol`.
  - `--algorithm`: `crystal-nn`, `minimum-distance`, `cut-off-dict`.
- **Export & sizing**:
  - `-o` extension infers `png`, `jpg`, or `pdf`. JPG defaults to `white` and rejects `--bg transparent`.
  - Multi-component renders (`--legend`, `--axes`) default to `--combined`. For separate panels, pass `--no-combined -o panels.zip` (optional `--format pdf|png|jpg`).
  - `--width` / `--height`: `64..6000` px; `--supersampling`: `1 | 2 | 4`; `--mesh-quality`: `low | medium | high | xhigh`; `--fit / --no-fit` (`"fit"` vs `"fixed"`). Both `widthPx × supersampling` and `heightPx × supersampling` must be `<= 8192`.
  - `-o` and `--write-spec` refuse to overwrite the input structure or `--spec` file.
  - `--write-spec PATH` writes a canonical snapshot with `source.sha256` and realized `sizing: "fixed"` dimensions.
  - `--strict` turns missing element/site/bond references or `source.sha256` mismatches into errors.
- **Worker & batching**:
  - `prl render` reuses a warm background worker (exits after 5 idle minutes). Use `--no-daemon` for isolated CI runs, `prl worker status|stop` to manage it, and `--backend auto|gpu|software` to control WebGL backend selection.
  - Multi-figure series in one browser session: `prl render --batch manifest.json --json` with `{ "version": 1, "defaults": { "spec": "...", "overrides": {...} }, "jobs": [{ "file": "...", "output": "...", "overrides": {...} }] }`.
  - For portable style reuse across doped/relaxed variants, omit `source.sha256`, `atoms.sites`, and `bonds.relations` from the shared `--spec`. Unordered bond-family keys (`Ti|O` == `O|Ti`) match automatically, and explicit `atoms.elements.*.color` overrides layer onto `autoDistinguishColors`.

## Minimal `FigureSpec v1` Example

```json
{
  "version": 1,
  "camera": { "view": [1, 1, 0], "rollDegrees": 15 },
  "bonding": {
    "algorithm": "crystal-nn",
    "cutoffs": { "Ti|O": { "minAngstrom": 1.5, "maxAngstrom": 2.3 } }
  },
  "atoms": {
    "colorScheme": "vesta-soft",
    "elements": {
      "Ti": { "color": "#4F8CC9" },
      "Sr": { "opacity": 0.7 }
    }
  },
  "bonds": { "visible": true, "families": { "Ti|O": { "radiusAngstrom": 0.08 } } },
  "polyhedra": { "visible": true, "opacity": 0.45 },
  "unitCell": { "visible": true },
  "scene": { "material": "modern-matte", "lighting": { "intensityScale": 1.05 } },
  "legend": { "visible": true },
  "axes": { "visible": true },
  "export": {
    "widthPx": 2400,
    "heightPx": 2000,
    "sizing": "fit",
    "background": "white",
    "supersampling": 2,
    "meshQuality": "high",
    "composition": "combined"
  }
}
```
