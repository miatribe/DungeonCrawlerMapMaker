/** Editor state (Zustand). The map itself lives in `doc`; every change goes through `exec`. */
import { create } from "zustand";
import {
  apply, cellKey, collectLinks, createHistory, type Link, type Runtime, type Start, createMap, loadProject, redo as redoH, resolve, saveProject, stringifyProject,
  undo as undoH, validate, type Command, type EditorState, type History, type MapDoc, type Problem,
  type ProjectFile, type ResolvedMap,
} from "../core";
import type { View } from "../render/canvas2d/view";
import type { Hit } from "../render/canvas2d/hit";
import type { GridPos } from "../core/geometry";
import type { Prop } from "../core/schema";
import type { FileHandle } from "./persistence";
import basicsText from "../../examples/doors-levers-levels.dcmm?raw";
import trapsText from "../../examples/trap-gauntlet.dcmm?raw";
import keepText from "../../examples/keep-of-echoes.dcmm?raw";

export type ToolId = "select" | "paint" | "room" | "erase" | "edge" | "material" | "vertical" | "prop" | "start";
export type DockTab = "levels" | "events" | "flags" | "types" | "problems";
export type ViewMode = "2d" | "3d" | "play";

export interface Playtest {
  runtime: Runtime;
  /** Where this run started, for Restart. */
  from: Start;
  /** View to return to on exit. */
  returnTo: "2d" | "3d";
}

/** "Pick on map" mode: the next click answers a form field instead of using the tool. */
export type PickKind = "cell" | "edge" | "prop";
export interface PickRequest {
  kinds: PickKind[];
  prompt: string;
  /** Which form control asked, so only that button shows as active. */
  owner?: string;
  resolve: (r: { kind: "cell"; pos: GridPos } | { kind: "edge"; key: string } | { kind: "prop"; id: string }) => void;
}
export type MaterialTarget = "auto" | "floor" | "ceiling" | "walls" | "all";

export interface Selection {
  cells: string[];
  edges: string[];
  props: string[];
}

const EMPTY_SEL: Selection = { cells: [], edges: [], props: [] };

export const EXAMPLES: Record<string, { name: string; text: string }> = {
  "doors-levers-levels": { name: "Doors, Levers and Levels", text: basicsText },
  "trap-gauntlet": { name: "Trap Gauntlet", text: trapsText },
  "keep-of-echoes": { name: "The Keep of Echoes (full game)", text: keepText },
};

interface Derived {
  resolved: ResolvedMap;
  problems: Problem[];
  problemCells: Set<string>;
  links: Link[];
}

function derive(doc: MapDoc): Derived {
  const resolved = resolve(doc);
  const problems = validate(doc, resolved);
  const problemCells = new Set(problems.filter((p) => p.severity === "error" && p.cell).map((p) => cellKey(p.cell!)));
  return { resolved, problems, problemCells, links: collectLinks(doc) };
}

export interface EditorStore extends Derived {
  doc: MapDoc;
  history: History;
  assets: NonNullable<ProjectFile["assets"]>;
  notes: NonNullable<EditorState["notes"]>;
  fileName: string | null;
  fileHandle: FileHandle | undefined;
  dirty: boolean;

  tool: ToolId;
  activeConnection: string;
  activeVertical: string;
  activeMaterial: string;
  materialTarget: MaterialTarget;
  verticalDir: "down" | "up";
  createMissing: boolean;
  activeProp: string;
  dockTab: DockTab;
  dockHeight: number;
  showAllLinks: boolean;
  editingEvent: string | null;
  pick: PickRequest | null;
  viewMode: ViewMode;
  /** 3D view shows only the current level and below. */
  cutaway: boolean;
  playtest: Playtest | null;
  /** Bumped on every runtime change so the HUD re-renders. */
  playTick: number;
  /** Values custom conditions return during playtest (default true). */
  customConds: Record<string, boolean>;
  /** Bumped when an uploaded texture image finishes loading. */
  textureTick: number;
  helpOpen: boolean;
  level: number;
  view: View;
  ghostAbove: boolean;
  ghostBelow: boolean;
  selection: Selection;
  hover: Hit | null;
  hoverProp: string | null;
  preview: { cells?: GridPos[]; mode: "add" | "remove" | "select" } | null;
  /** A prop being dragged in 2D, at the spot it would be dropped. Drawn instead of the stored one. */
  propDrag: Prop | null;
  cursor: { x: number; y: number } | null;
  toast: { text: string; kind: "info" | "error"; at: number } | null;
  exportOpen: boolean;
  /** Bumped when something outside wants the viewport to re-center. */
  focusRequest: { x: number; y: number; at: number } | null;
  /** The viewport should fit the map once it knows its size (file had no saved view). */
  pendingFit: boolean;

  exec(cmd: Command): void;
  undo(): void;
  redo(): void;
  setTool(t: ToolId): void;
  setLevel(z: number): void;
  setView(v: View): void;
  select(sel: Partial<Selection>, additive?: boolean): void;
  clearSelection(): void;
  set(p: Partial<EditorStore>): void;
  notify(text: string, kind?: "info" | "error"): void;
  newMap(): void;
  loadText(text: string, opts?: { fileName?: string | null; handle?: FileHandle; silent?: boolean }): boolean;
  projectText(): string;
  markSaved(fileName: string | null, handle: FileHandle | undefined): void;
  focusCell(x: number, y: number, z: number): void;
}

/**
 * A playtest runs on the map it started with, so replacing the map ends it and returns to
 * the 2D editor. Other views are left as they are.
 */
function leavePlaytest(s: Pick<EditorStore, "viewMode">): Partial<EditorStore> {
  return s.viewMode === "play" ? { viewMode: "2d", playtest: null, pick: null, preview: null, propDrag: null } : { playtest: null };
}

export const useEditor = create<EditorStore>((set, get) => {
  const initial = createMap();

  const commit = (doc: MapDoc, history: History) => {
    set({ doc, history, dirty: true, ...derive(doc) });
    // drop selected things that no longer exist
    const s = get();
    const sel = s.selection;
    const cells = sel.cells.filter((k) => doc.cells[k]);
    const edges = sel.edges.filter((k) => doc.edges[k]);
    const props = sel.props.filter((k) => doc.props[k]);
    if (cells.length !== sel.cells.length || edges.length !== sel.edges.length || props.length !== sel.props.length)
      set({ selection: { cells, edges, props } });
  };

  return {
    doc: initial,
    history: createHistory(),
    ...derive(initial),
    assets: {},
    notes: [],
    fileName: null,
    fileHandle: undefined,
    dirty: false,

    tool: "paint",
    activeConnection: "door",
    activeVertical: "hatch",
    activeMaterial: "stone",
    materialTarget: "auto",
    verticalDir: "down",
    createMissing: true,
    activeProp: "lever",
    dockTab: "levels",
    dockHeight: 210,
    showAllLinks: false,
    editingEvent: null,
    pick: null,
    viewMode: "2d",
    cutaway: true,
    playtest: null,
    playTick: 0,
    customConds: {},
    textureTick: 0,
    helpOpen: false,
    level: 0,
    view: { panX: 80, panY: 80, zoom: 36 },
    ghostAbove: false,
    ghostBelow: true,
    selection: EMPTY_SEL,
    hover: null,
    hoverProp: null,
    preview: null,
    propDrag: null,
    cursor: null,
    toast: null,
    exportOpen: false,
    focusRequest: null,
    pendingFit: false,

    exec(cmd) {
      const s = get();
      try {
        const r = apply(s.doc, s.history, cmd);
        if (r.changed) commit(r.doc, r.history);
      } catch (e) {
        get().notify((e as Error).message, "error");
      }
    },
    undo() {
      const s = get();
      const r = undoH(s.doc, s.history);
      if (r.changed) commit(r.doc, r.history);
    },
    redo() {
      const s = get();
      const r = redoH(s.doc, s.history);
      if (r.changed) commit(r.doc, r.history);
    },
    setTool: (tool) => set({ tool }),
    setLevel: (level) => set({ level }),
    setView: (view) => set({ view }),
    select(sel, additive = false) {
      const cur = get().selection;
      if (!additive) {
        set({ selection: { cells: sel.cells ?? [], edges: sel.edges ?? [], props: sel.props ?? [] } });
        return;
      }
      const toggle = (a: string[], b: string[] = []) => {
        const s = new Set(a);
        for (const x of b) s.has(x) ? s.delete(x) : s.add(x);
        return [...s];
      };
      set({ selection: { cells: toggle(cur.cells, sel.cells), edges: toggle(cur.edges, sel.edges), props: toggle(cur.props, sel.props) } });
    },
    clearSelection: () => set({ selection: EMPTY_SEL }),
    set: (p) => set(p),
    notify: (text, kind = "info") => set({ toast: { text, kind, at: Date.now() } }),

    newMap() {
      const doc = createMap();
      set({
        ...leavePlaytest(get()),
        doc, history: createHistory(), ...derive(doc), assets: {}, notes: [],
        fileName: null, fileHandle: undefined, dirty: false, selection: EMPTY_SEL, level: 0,
        view: { panX: 80, panY: 80, zoom: 36 }, tool: "room",
      });
      get().notify("New map. Drag with the Room tool to start.");
    },

    loadText(text, opts = {}) {
      const r = loadProject(text);
      if (!r.ok) {
        get().notify(`Couldn't open: ${r.problems[0]?.message ?? "unknown error"}`, "error");
        return false;
      }
      const v = r.editor.view ?? {};
      set({
        ...leavePlaytest(get()),
        doc: r.doc,
        history: createHistory(),
        ...derive(r.doc),
        assets: r.assets,
        notes: r.editor.notes ?? [],
        fileName: opts.fileName ?? null,
        fileHandle: opts.handle,
        dirty: false,
        selection: EMPTY_SEL,
        level: v.level ?? r.doc.start?.cell.z ?? 0,
        view: {
          panX: v.pan?.[0] ?? 80,
          panY: v.pan?.[1] ?? 80,
          zoom: v.zoom ?? 36,
        },
        ghostAbove: v.showLevelsAbove ?? false,
        ghostBelow: v.showLevelsBelow ?? true,
        pendingFit: !v.pan || v.zoom === undefined,
      });
      if (!opts.silent) {
        const extra = r.problems.length ? ` (${r.problems.length} load warning${r.problems.length > 1 ? "s" : ""})` : "";
        get().notify(`Opened ${r.doc.name}${r.migratedFrom ? ` (upgraded from format ${r.migratedFrom})` : ""}${extra}`);
      }
      return true;
    },

    projectText() {
      const s = get();
      const editor: EditorState = {
        view: {
          level: s.level,
          pan: [Math.round(s.view.panX), Math.round(s.view.panY)],
          zoom: s.view.zoom,
          showLevelsAbove: s.ghostAbove,
          showLevelsBelow: s.ghostBelow,
        },
      };
      if (s.notes.length) editor.notes = s.notes;
      return stringifyProject(saveProject(s.doc, { editor, assets: s.assets }));
    },

    markSaved: (fileName, fileHandle) => set({ fileName, fileHandle, dirty: false }),

    focusCell(x, y, z) {
      set({ level: z, focusRequest: { x, y, at: Date.now() } });
    },
  };
});

export const selectionSets = (s: Selection) => ({
  cells: new Set(s.cells),
  edges: new Set(s.edges),
  props: new Set(s.props),
});
