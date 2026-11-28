import { nextId } from "../../core";
import * as ops from "../../core/ops";
import { useEditor, type MaterialTarget } from "../store";
import { TOOLS } from "../tools";
import { Swatch, TextField } from "./fields";
import { BUILTIN_PATTERNS, isBuiltinTexture, PATTERN_LABEL } from "../../render/textures";

const KIND_HINT: Record<string, string> = {
  opening: "Open passage",
  door: "Usable door",
  gate: "Opened by events",
  wall: "Looks like a wall",
  custom: "Custom",
};

export function Palette() {
  const tool = useEditor((s) => s.tool);
  const info = TOOLS.find((t) => t.id === tool)!;
  return (
    <section className="panel">
      <header className="panel-head"><h2>{info.name}</h2><span className="kbd">{info.key}</span></header>
      <div className="panel-body">
        <p className="muted small">{info.hint}</p>
        {tool === "edge" && <ConnectionPalette />}
        {tool === "material" && <MaterialPalette />}
        {tool === "vertical" && <VerticalPalette />}
        {tool === "prop" && <PropPalette />}
      </div>
    </section>
  );
}

function ConnectionPalette() {
  const types = useEditor((s) => s.doc.connectionTypes);
  const materials = useEditor((s) => s.doc.materials);
  const active = useEditor((s) => s.activeConnection);
  const set = useEditor((s) => s.set);
  return (
    <div className="choice-list" role="listbox" aria-label="Connection types">
      {Object.entries(types)
        .filter(([, t]) => t.axis !== "vertical")
        .map(([id, t]) => (
          <button key={id} role="option" aria-selected={active === id} className={`choice${active === id ? " active" : ""}`} onClick={() => set({ activeConnection: id })}>
            <Swatch color={(t.material && materials[t.material]?.color) || (t.kind === "opening" ? "#5fd36b" : "#e0a050")} />
            <span className="lbl">{t.name}</span>
            <span className="muted small">{Object.keys(t.states).join(" / ")}</span>
            <span className="muted small hint">{KIND_HINT[t.kind] ?? t.kind}</span>
          </button>
        ))}
      <p className="muted small">Hatches, pits and ladders go through floors and ceilings: use the Vertical connections tool (U).</p>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={value === o.id} className={value === o.id ? "active" : ""} onClick={() => onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  );
}

function PropPalette() {
  const types = useEditor((s) => s.doc.propTypes);
  const active = useEditor((s) => s.activeProp);
  const set = useEditor((s) => s.set);
  return (
    <div className="choice-list" role="listbox" aria-label="Prop types">
      {Object.entries(types).map(([id, t]) => (
        <button key={id} role="option" aria-selected={active === id} className={`choice${active === id ? " active" : ""}`} onClick={() => set({ activeProp: id })}>
          <Swatch color={t.preview?.color ?? "#e0a050"} />
          <span className="lbl">{t.name}</span>
          <span className="muted small">{t.states.join(" / ")}</span>
        </button>
      ))}
      <p className="muted small">Add your own prop types in the Types tab below. Give a prop an On use event in the Inspector to make it do something.</p>
    </div>
  );
}

function VerticalPalette() {
  const types = useEditor((s) => s.doc.connectionTypes);
  const s = useEditor();
  return (
    <>
      <Segmented<"down" | "up">
        label="Direction"
        value={s.verticalDir}
        onChange={(verticalDir) => s.set({ verticalDir })}
        options={[{ id: "down", label: "Down through floor" }, { id: "up", label: "Up through ceiling" }]}
      />
      <div className="choice-list" role="listbox" aria-label="Vertical connection types">
        {Object.entries(types)
          .filter(([, t]) => t.axis !== "horizontal")
          .map(([id, t]) => (
            <button key={id} role="option" aria-selected={s.activeVertical === id} className={`choice${s.activeVertical === id ? " active" : ""}`} onClick={() => s.set({ activeVertical: id })}>
              <Swatch color={(t.material && s.doc.materials[t.material]?.color) || (t.kind === "pit" ? "#000000" : "#5fd36b")} />
              <span className="lbl">{t.name}</span>
              <span className="muted small">{Object.keys(t.states).join(" / ")}</span>
            </button>
          ))}
      </div>
      <label className="check-row">
        <input type="checkbox" checked={s.createMissing} onChange={(e) => s.set({ createMissing: e.target.checked })} />
        <span>Create the cell on the other side if it's missing</span>
      </label>
      <p className="muted small">Connections join a cell to the one directly above or below it. Open connections between stacked cells make one tall space.</p>
    </>
  );
}

const MAX_TEXTURE = 1024;

function TexturePicker({ materialId }: { materialId: string }) {
  const mat = useEditor((s) => s.doc.materials[materialId]);
  const assets = useEditor((s) => s.assets);
  const exec = useEditor((s) => s.exec);
  const set = useEditor((s) => s.set);
  const notify = useEditor((s) => s.notify);
  if (!mat) return null;
  const setTexture = (texture: string | undefined) => {
    const next = { ...mat };
    if (texture) next.texture = texture; else delete next.texture;
    exec(ops.define("material", materialId, next));
  };
  const upload = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) { notify("Use a PNG, JPEG or WebP image.", "error"); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const data = String(reader.result);
        const img = new Image();
        img.onload = () => {
          if (img.naturalWidth > MAX_TEXTURE || img.naturalHeight > MAX_TEXTURE) { notify(`Images can be at most ${MAX_TEXTURE}×${MAX_TEXTURE} px.`, "error"); return; }
          const s = useEditor.getState();
          let n = 1; while (s.assets[`tex_${n}`]) n++;
          const id = `tex_${n}`;
          set({ assets: { ...s.assets, [id]: { mime: f.type as "image/png" | "image/jpeg" | "image/webp", data } } });
          setTexture(id);
          notify(`Uploaded ${f.name} as ${id}`);
        };
        img.onerror = () => notify("That image couldn't be read.", "error");
        img.src = data;
      };
      reader.readAsDataURL(f);
    };
    input.click();
  };
  return (
    <>
      <select
        value={mat.texture ?? ""}
        aria-label="Texture"
        onChange={(e) => { const v = e.target.value; if (v === "__upload") upload(); else setTexture(v || undefined); }}
      >
        <option value="">(color only)</option>
        <optgroup label="Built-in patterns">
          {BUILTIN_PATTERNS.map((p) => <option key={p} value={`builtin:${p}`}>{PATTERN_LABEL[p]}</option>)}
        </optgroup>
        {Object.keys(assets).length > 0 && (
          <optgroup label="Uploaded">
            {Object.keys(assets).map((id) => <option key={id} value={id}>{id}</option>)}
          </optgroup>
        )}
        {mat.texture && !isBuiltinTexture(mat.texture) && !assets[mat.texture] && <option value={mat.texture}>{mat.texture} (missing)</option>}
        <option value="__upload">Upload image…</option>
      </select>
    </>
  );
}

const TARGETS: { id: MaterialTarget; label: string }[] = [
  { id: "auto", label: "Face" },
  { id: "floor", label: "Floor" },
  { id: "ceiling", label: "Ceiling" },
  { id: "walls", label: "Walls" },
  { id: "all", label: "All" },
];

function MaterialPalette() {
  const materials = useEditor((s) => s.doc.materials);
  const active = useEditor((s) => s.activeMaterial);
  const target = useEditor((s) => s.materialTarget);
  const set = useEditor((s) => s.set);
  const exec = useEditor((s) => s.exec);
  const mat = materials[active];

  const add = () => {
    const id = nextId("material", Object.keys(materials));
    exec(ops.define("material", id, { name: "New material", color: "#808080" }));
    set({ activeMaterial: id });
  };

  return (
    <>
      <div className="segmented" role="radiogroup" aria-label="Paint target">
        {TARGETS.map((t) => (
          <button key={t.id} role="radio" aria-checked={target === t.id} className={target === t.id ? "active" : ""} onClick={() => set({ materialTarget: t.id })}>{t.label}</button>
        ))}
      </div>
      <p className="muted small">{target === "auto" ? "Click near a wall to paint that wall face, or the middle of a cell to paint its floor." : `Paints the ${target === "all" ? "whole cell" : target} of each cell you click.`}</p>
      <div className="swatch-grid" role="listbox" aria-label="Materials">
        {Object.entries(materials).map(([id, m]) => (
          <button key={id} role="option" aria-selected={active === id} title={`${m.name} (${id})`} className={`swatch-btn${active === id ? " active" : ""}`} style={{ background: m.color }} onClick={() => set({ activeMaterial: id })} />
        ))}
        <button className="swatch-btn add" title="New material" onClick={add} aria-label="New material">+</button>
      </div>
      {mat && (
        <div className="mat-edit">
          <div className="row"><span className="row-label">Id</span><span className="row-field mono">{active}</span></div>
          <div className="row">
            <span className="row-label">Name</span>
            <span className="row-field"><TextField value={mat.name} onCommit={(name) => exec(ops.define("material", active, { ...mat, name }))} /></span>
          </div>
          <div className="row">
            <span className="row-label">Color</span>
            <span className="row-field">
              <input type="color" value={mat.color} onChange={(e) => exec(ops.define("material", active, { ...mat, color: e.target.value }))} />
              <span className="mono small">{mat.color}</span>
            </span>
          </div>
          <div className="row">
            <span className="row-label">Texture</span>
            <span className="row-field"><TexturePicker materialId={active} /></span>
          </div>
          <p className="muted small">Textures are for previews only. Built-in patterns are tinted by the color. Uploaded images are saved in the project file and left out of exports unless you ask for them.</p>
        </div>
      )}
    </>
  );
}
