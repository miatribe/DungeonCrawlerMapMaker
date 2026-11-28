import { describe, expect, it } from "vitest";
import { offsetAt, propAnchor, turnRotation } from "../src/core";
import { propPose } from "../src/render/mesh/buildMesh";

const C = { x: 2, y: 3, z: 0 };

describe("prop surface offsets", () => {
  it("anchors at the center of the surface by default", () => {
    expect(propAnchor({ cell: C })).toEqual({ x: 2.5, y: 3.5, h: 0 });
    expect(propAnchor({ cell: C, side: "up" })).toEqual({ x: 2.5, y: 3.5, h: 1 });
    expect(propAnchor({ cell: C, side: "north" })).toEqual({ x: 2.5, y: 3, h: 0.5 });
    expect(propAnchor({ cell: C, side: "east" })).toEqual({ x: 3, y: 3.5, h: 0.5 });
  });

  it("measures floor offsets east and south, wall offsets right and up", () => {
    expect(propAnchor({ cell: C, offset: { u: 0.2, v: -0.1 } })).toEqual({ x: 2.7, y: 3.4, h: 0 });
    // facing the south wall from inside, right is west
    expect(propAnchor({ cell: C, side: "south", offset: { u: 0.25, v: 0.3 } })).toEqual({ x: 2.25, y: 4, h: 0.8 });
    // facing the west wall, right is north
    expect(propAnchor({ cell: C, side: "west", offset: { u: 0.25, v: 0 } })).toEqual({ x: 2, y: 3.25, h: 0.5 });
  });

  it("turns a point back into an offset, clamped to the surface", () => {
    expect(offsetAt(C, undefined, { x: 2.7, y: 3.4 })).toEqual({ u: 0.2, v: -0.1 });
    expect(offsetAt(C, undefined, { x: 2.51, y: 3.49 })).toBeUndefined(); // snaps to the center
    expect(offsetAt(C, undefined, { x: 9, y: 3.5 })).toEqual({ u: 0.4, v: 0 });
    expect(offsetAt(C, "south", { x: 2.25, y: 4, h: 0.8 })).toEqual({ u: 0.25, v: 0.3 });
    // without a height, a wall offset keeps the height it had
    expect(offsetAt(C, "south", { x: 2.25, y: 3.9 }, 0.1)).toEqual({ u: 0.25, v: 0.1 });
    for (const side of ["north", "east", "south", "west", "up", undefined] as const) {
      const offset = { u: -0.15, v: 0.35 };
      expect(offsetAt(C, side, propAnchor({ cell: C, side, offset }))).toEqual(offset);
    }
  });

  it("keeps rotations within a turn and passes them to the 3D pose", () => {
    expect(turnRotation(undefined, -15)).toBe(345);
    expect(turnRotation(350, 90)).toBe(80);
    expect(turnRotation(90, 0)).toBe(90);
    expect(propPose({ cell: C, side: "east", rotation: 45 }, 1)).toMatchObject({ mount: "east", rotation: 45 });
    expect(propPose({ cell: C }, 1).rotation).toBe(0);
  });
});
