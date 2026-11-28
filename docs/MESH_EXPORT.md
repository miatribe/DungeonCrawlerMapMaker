# DCMM mesh export (`.glb`)

**File → Export → 3D mesh (.glb)** writes the built level as a glTF 2.0 binary file. Use it when you want an artist to rework the level's look in Blender (or another 3D tool) while your game still uses the **JSON export** for movement and logic.

The two files describe the same map:

| | JSON export (`.json`) | Mesh export (`.glb`) |
|---|---|---|
| What it is | The grid: cells, connections, props, logic | What the level looks like |
| Who reads it | Your game code | Blender, or your engine's model importer |
| Can you edit it freely? | Re-export from DCMM | Yes. Reshape, re-texture, add detail |

DCMM doesn't read `.glb` files back. Keep editing the map in DCMM, and treat the mesh as art that sits on top of the grid. If you change the layout in DCMM, export again and redo the art that changed.

## Coordinates and scale

The mesh uses glTF's axes (Y up, right-handed, 1 unit = 1 meter) in the **same world units as the JSON export** (see [EXPORT_FORMAT.md §2](EXPORT_FORMAT.md#2-coordinates-and-units)):

- `X = x · cellSize` (east)
- `Y = z · levelHeight` (up)
- `Z = y · cellSize` (south, so north = −Z)

Cell `(x, y, z)` covers the box from `(x, z, y) · scale` to `(x + 1, z + 1, y + 1) · scale`. If you load the JSON and the mesh at the same origin, every cell lines up with its piece of the mesh. Godot uses these axes as they are. Blender's glTF importer turns them into Blender's Z-up axes, so north becomes +Y in Blender.

## What's in the file

```
<map name>        root node. extras.dcmm = { mapId, cellSize, levelHeight, axes }
  Level_<z>       floors, ceilings and walls of one level, with its origin on that level's floor
  Connections     one node per door, gate, hatch, grate, ladder, sliding wall and pit
  Props           one node per prop
  PlayerStart     empty at the start cell's floor, turned to face the start direction (its own −Z)
```

Every node DCMM writes has custom data under `extras.dcmm`, which Blender shows as **Custom Properties** and engines usually expose as metadata (`userData` in three.js, node metadata in Godot):

- **Level:** `{ kind: "level", z, name }`
- **Connection:** `{ kind: "connection", key, id?, type, connectionKind, state, from, dir, origin, tags?, data? }`. `key` and `id` match the edge in the JSON export.
- **Prop:** `{ kind: "prop", id, type, state, cell, side, rotation, tags?, data? }`. `id` matches the prop in the JSON export.

Your game finds the object for an edge or prop by its `key`/`id` (or by its node name), and can then animate it or swap it for something else.

### Static geometry

Faces are single quads (two triangles) per cell side, with **normals pointing into the cells**, the same as the editor's 3D view. Vertices are shared within each material. Each material in DCMM becomes one glTF material, **named by its material id**, with its preview color as the base color. Textures aren't exported. UVs run one tile per cell (floors use the grid's x/y, walls run 0–1 along the wall and up by height), so a tiling texture lines up with the grid.

A wall between two cells that have no connection is two faces back to back, one facing each cell. Turn on **Two-sided materials** if you want the walls to show from outside the rooms too (it sets glTF's `doubleSided`; no geometry is added).

### Connections

These are built in their **rest pose** (closed or lowered), whatever state they were authored in. The node's `state` property tells you the authored state. Each node's origin sits where it moves from, so you can animate it about its own axes:

| Kind | Origin (`origin` in extras) | How the 3D view moves it |
|---|---|---|
| Door | `hinge`: on the floor at one end of the doorway; local +X runs along the doorway | Turns about its local Y |
| Gate, wall-plane grate, custom | `bottom-left`, same frame as a door | Gate slides up its local Y; sliding wall sinks down |
| Hatch | `hinge`: on one edge of the hole | Turns about its local Z |
| Floor grate | `cell-corner` | Shown or hidden |
| Ladder | `lower-cell-center`, against the wall at its local −Z (or free-standing) | Doesn't move |
| Pit | `cell-center` of the hole, no geometry | Doesn't move |

Openings with no look of their own (doorless doorways, open floors between levels) aren't exported: they're simply gaps in the level mesh.

### Props

Each prop node is at the prop's position, turned the way the 3D view shows it:

- On a **floor**, local +Y is up.
- On a **wall**, local +Z points out of the wall into the room.
- On a **ceiling**, the node is flipped so local +Y points down.

With **Prop placeholder boxes** on, each prop gets a rough box sized for its icon (lever, chest, button, plate, sign or generic), in a material named `prop_<type>`. Turn it off to get empty nodes instead, which is handy when you'll replace every prop with your own model.

## Options

| Option | Default | Effect |
|---|---|---|
| Two-sided materials | off | Sets `doubleSided` on every material |
| Include connections | on | Adds the `Connections` group |
| Include props | on | Adds the `Props` group |
| Prop placeholder boxes | on | Off = props are empty nodes |

## Workflow in Blender

1. In DCMM, export both the JSON and the `.glb`.
2. In Blender, use **File → Import → glTF 2.0** to open the `.glb`. Each level is its own object, and each material slot is named after its DCMM material id.
3. Rework the art. Keep each object's origin and name if your game finds connections and props by name. Custom Properties carry the DCMM ids.
4. Export it from Blender for your engine. In the game, load the DCMM JSON for the grid and logic, and place the model at the origin.
