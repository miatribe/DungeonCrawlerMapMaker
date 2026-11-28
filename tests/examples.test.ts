import { describe, expect, it } from "vitest";
import { resolve, Runtime, validate, type MapDoc } from "../src/core";
import { basics, traps } from "./fixtures/examples";
import { keep } from "./fixtures/maps";
import { thinWalls } from "./thinWalls";

const P = (x: number, y: number, z = 0) => ({ x, y, z });

/** A runtime whose delayed events wait until `flush()`. */
function play(doc: MapDoc) {
  const queue: (() => void)[] = [];
  const rt = new Runtime(resolve(doc), { schedule: (f) => { queue.push(f); } });
  rt.begin();
  const flush = () => { while (queue.length) queue.shift()!(); };
  const last = () => rt.state.log.filter((l) => l.kind === "message").at(-1)?.text ?? "";
  const at = () => rt.state.player.pos;
  const walk = (n: number) => { for (let i = 0; i < n; i++) expect(rt.move("forward"), `step ${i + 1} from ${JSON.stringify(at())}`).toMatchObject({ ok: true }); };
  return { rt, flush, last, at, walk };
}

describe.each([["basics", basics], ["traps", traps]] as const)("%s example", (_, build) => {
  it("validates with no problems at all", () => {
    expect(validate(build())).toEqual([]);
  });
});

describe.each([["basics", basics], ["traps", traps], ["keep", keep]] as const)("%s example", (name, build) => {
  it("has no thin walls or floors: rooms meet only through openings, doorways and vertical connections", () => {
    // the Keep's secret wall stands in a doorway, like a door
    expect(thinWalls(build(), ["opening", "door", "gate", ...(name === "keep" ? ["wall"] : [])])).toEqual([]);
  });
});

describe("Doors, Levers and Levels", () => {
  it("uses every vertical connection, with every cell one level tall", () => {
    const doc = basics();
    const r = resolve(doc);
    const kinds = new Set(r.edges.map((e) => doc.connectionTypes[e.type]!.kind));
    for (const k of ["opening", "hatch", "ladder", "pit", "grate"]) expect(kinds.has(k as never), k).toBe(true);
    expect(r.edges.filter((e) => e.type === "open").length).toBeGreaterThan(9); // the tall hall plus the shaft
    expect(r.levels.map((l) => l.z)).toEqual([0, 1]);
  });

  it("can be played from start to finish", () => {
    const { rt, last, at, walk } = play(basics());
    expect(last()).toMatch(/Doors, levers and levels/);

    // a plain door
    walk(1);
    expect(rt.move("forward")).toEqual({ ok: false, reason: "closed" });
    rt.use();
    expect(rt.state.edges["2,1,0:east"]).toBe("open");
    walk(2);
    expect(at()).toEqual(P(4, 1));

    // a locked door and its lever
    walk(2);
    expect(rt.move("forward")).toEqual({ ok: false, reason: "closed" });
    expect(last()).toMatch(/lever on the north wall/);
    rt.turn("left"); walk(1); rt.turn("left"); walk(1); rt.turn("right");
    expect(at()).toEqual(P(5, 0));
    rt.use();
    expect(rt.state.edges["6,1,0:east"]).toBe("open");
    rt.use();
    expect(rt.state.edges["6,1,0:east"]).toBe("locked");
    rt.use();
    expect(rt.state.props.lever).toBe("on");

    // three levers for the vault door
    rt.turn("right"); walk(1); rt.turn("right"); walk(1); rt.turn("left"); walk(2);
    expect(at()).toEqual(P(8, 1));
    expect(last()).toMatch(/three levers/);
    rt.turn("right"); walk(2); rt.turn("right"); rt.use();
    expect(rt.state.props.lever_a).toBe("on");
    expect(rt.state.edges["11,1,0:east"]).toBe("locked");
    rt.turn("left"); rt.turn("left"); walk(2); rt.turn("right"); rt.use();
    expect(rt.state.props.lever_c).toBe("on");
    expect(rt.state.edges["11,1,0:east"]).toBe("locked");
    rt.turn("right"); rt.turn("right"); walk(3);
    expect(at()).toEqual(P(10, 0));
    rt.use();
    expect(rt.state.edges["11,1,0:east"]).toBe("open");
    rt.use(); // one lever down locks it again
    expect(rt.state.edges["11,1,0:east"]).toBe("locked");
    expect(last()).toMatch(/slams shut/);
    rt.use();
    expect(rt.state.edges["11,1,0:east"]).toBe("open");

    // past the vault: the levels
    // the tall hall, the ladder up to the balcony, and a drop back to the hall floor
    rt.turn("right"); walk(1); rt.turn("right"); walk(1); rt.turn("left"); walk(3);
    expect(at()).toEqual(P(14, 1));
    expect(last()).toMatch(/tunnel leads on east/);
    walk(3);
    expect(at()).toEqual(P(17, 1));
    expect(last()).toMatch(/two levels tall/);
    rt.turn("right"); walk(1); rt.turn("left"); walk(2); rt.turn("right"); walk(1);
    expect(at()).toEqual(P(19, 3));
    rt.use();
    expect(at()).toEqual(P(19, 3, 1));
    rt.turn("right"); walk(1); rt.turn("right");
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(at()).toEqual(P(18, 2));

    // the corridor and its ladder up to the upper room
    rt.turn("right"); walk(1); rt.turn("left"); walk(1); rt.turn("right"); walk(2);
    expect(at()).toEqual(P(21, 1));
    expect(rt.move("forward")).toEqual({ ok: true, climbed: "up" });
    expect(at()).toEqual(P(21, 1, 1));
    walk(2);
    expect(at()).toEqual(P(23, 1, 1));

    // grate holds, trapdoor opens with the lever
    rt.turn("right"); walk(1);
    expect(at()).toEqual(P(23, 2, 1));
    expect(last()).toMatch(/grate/);
    rt.move("back"); rt.turn("left"); walk(2); rt.turn("left"); rt.use();
    expect(rt.state.edges["25,2,0:up"]).toBe("open");
    rt.turn("right"); rt.turn("right");
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(at()).toEqual(P(25, 2));

    // ladder up, open shaft down
    rt.turn("left"); walk(1); rt.turn("left"); walk(1);
    expect(at()).toEqual(P(26, 1));
    rt.use();
    expect(at()).toEqual(P(26, 1, 1));
    rt.turn("left"); walk(2); rt.turn("left");
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(at()).toEqual(P(24, 2));

    // ladder up again, pit down
    rt.turn("left"); walk(2); rt.turn("left"); walk(1); rt.use();
    expect(at()).toEqual(P(26, 1, 1));
    rt.turn("right"); rt.turn("right");
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(at()).toEqual(P(26, 2));

    // the treasure in the room below
    walk(2); rt.turn("right"); walk(3);
    expect(at()).toEqual(P(23, 4));
    rt.use();
    expect(rt.state.flags.treasure).toBe(true);
    expect(last()).toMatch(/You win/);
  });
});

describe("Trap Gauntlet", () => {
  it("can be played from start to finish", () => {
    const { rt, flush, last, at, walk } = play(traps());
    const hits = () => rt.state.flags.hits;
    expect(last()).toMatch(/Five traps/);

    // dart plate: dodge it, then get hit
    walk(4);
    expect(rt.state.props.dart_plate).toBe("down");
    walk(1); flush();
    expect(last()).toMatch(/whistles/);
    expect(hits()).toBe(0);
    expect(rt.state.props.dart_plate).toBe("up");
    rt.move("back"); flush();
    expect(last()).toMatch(/hits you/);
    expect(hits()).toBe(1);

    // spike pit: fall in, climb out, go around
    walk(3);
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(hits()).toBe(2);
    flush();
    expect(at()).toEqual(P(7, 1));
    rt.turn("left"); walk(1); rt.turn("right"); walk(2); rt.turn("right"); walk(1); rt.turn("left");
    expect(at()).toEqual(P(9, 1));

    // hidden trapdoor, then the ladder out of the cellar
    walk(2);
    expect(rt.move("forward")).toEqual({ ok: true, fell: 1 });
    expect(at()).toEqual(P(12, 1, -1));
    expect(rt.state.edges["12,1,-1:up"]).toBe("closed");
    expect(hits()).toBe(3);
    walk(1);
    expect(rt.move("forward")).toEqual({ ok: true, climbed: "up" });
    expect(at()).toEqual(P(13, 1));

    // rune floor: one wrong step, then the safe path
    walk(2);
    expect(at()).toEqual(P(14, 1));
    expect(hits()).toBe(4);
    rt.turn("right"); walk(1); rt.turn("left"); walk(2); rt.turn("left"); walk(2); rt.turn("right"); walk(2); rt.turn("right"); walk(1); rt.turn("left");
    expect(at()).toEqual(P(18, 1));
    expect(hits()).toBe(4);

    // the flooding room
    walk(3);
    expect(rt.state.edges["19,1,0:east"]).toBe("locked");
    expect(rt.surface(P(20, 0), "down")).toBe("water");
    flush();
    expect(hits()).toBe(5);
    walk(1); rt.use();
    expect(rt.state.edges["19,1,0:east"]).toBe("open");
    expect(rt.surface(P(20, 0), "down")).toBe("flagstone");
    expect(last()).toMatch(/beat the gauntlet\. The hits/);
  });

  it("praises a clean run", () => {
    const { rt, flush, last } = play(traps());
    rt.state.player.pos = P(20, 1); rt.state.player.facing = "east";
    rt.move("forward"); rt.move("forward"); rt.use(); flush();
    expect(last()).toMatch(/without a scratch/);
  });
});

