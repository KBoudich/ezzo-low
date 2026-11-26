import type { DiagramShape } from "@ezzo-low/graph";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { Area } from "./groups";

/** What a shape on the canvas can ask the designer to do. */
export type ShapeActions = {
  edit: (id: string, patch: Partial<Pick<DiagramShape, "label" | "tone">>) => void;
  resize: (id: string, rect: { x: number; y: number; width: number; height: number }) => void;
};
export const ShapeContext = createContext<ShapeActions | undefined>(undefined);

const TONE_NAME: Record<NonNullable<DiagramShape["tone"]>, string> = {
  neutral: "Plain",
  public: "Public subnet",
  private: "Private subnet",
  vpc: "VPC",
  cloud: "AWS Cloud",
};
export const TONES = Object.entries(TONE_NAME) as [NonNullable<DiagramShape["tone"]>, string][];

/**
 * A free group, note or piece of text. It is drawn on the canvas but is not infrastructure: it lives in the graph file
 * and never in the code, and says so ("note", "group") for a screen reader.
 */
export function ShapeNode({ id, data, selected }: NodeProps) {
  const shape = (data as { shape: DiagramShape }).shape;
  const actions = useContext(ShapeContext);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(shape.label);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(shape.label), [shape.label]);
  useEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);
  const commit = () => {
    setEditing(false);
    const next = text.trim() === "" ? shape.label : text;
    if (next !== shape.label) actions?.edit(id, { label: next });
  };
  const tone = shape.tone ?? "neutral";
  return (
    <fieldset
      className={`shape shape-${shape.type} tone-${tone} ${selected ? "sel" : ""}`}
      onDoubleClick={() => setEditing(true)}
    >
      <legend className="sr-only">
        {shape.type === "group" ? "Group" : shape.type === "note" ? "Note" : "Text"}: {shape.label}
      </legend>
      <NodeResizer
        isVisible={selected}
        minWidth={shape.type === "text" ? 60 : 100}
        minHeight={shape.type === "text" ? 28 : 56}
        onResizeEnd={(_, p) =>
          actions?.resize(id, { x: p.x, y: p.y, width: p.width, height: p.height })
        }
      />
      {editing ? (
        <textarea
          ref={field}
          className="shape-edit nodrag nowheel"
          aria-label="Text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setText(shape.label);
              setEditing(false);
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commit();
            }
          }}
        />
      ) : (
        <div className={shape.type === "group" ? "shape-title" : "shape-body"}>{shape.label}</div>
      )}
    </fieldset>
  );
}

/** An area the code implies (a VPC, the AWS Cloud). Not interactive: it follows what it contains. */
export function AreaNode({ data }: NodeProps) {
  const area = (data as { area: Area }).area;
  return (
    <div className={`shape shape-group shape-area tone-${area.tone}`} aria-hidden="true">
      <div className="shape-title">{area.label}</div>
    </div>
  );
}

/** The inspector for a selected group, note or text. */
export function ShapeInspector({
  shape,
  onEdit,
  onDelete,
}: {
  shape: DiagramShape;
  onEdit: (patch: Partial<Pick<DiagramShape, "label" | "tone">>) => void;
  onDelete: () => void;
}) {
  const [text, setText] = useState(shape.label);
  const textId = useId();
  const toneId = useId();
  useEffect(() => setText(shape.label), [shape.label]);
  const kind = shape.type === "group" ? "Group" : shape.type === "note" ? "Note" : "Text";
  return (
    <>
      <h3>{kind}</h3>
      <div className="sub">
        Part of the picture only: it is saved with the diagram and never written into your code.
        Drag a component into a group to keep them together.
      </div>
      <div className="field">
        <label htmlFor={textId}>{shape.type === "group" ? "title" : "text"}</label>
        {shape.type === "group" ? (
          <input
            id={textId}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => text.trim() && text !== shape.label && onEdit({ label: text })}
          />
        ) : (
          <textarea
            id={textId}
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => text.trim() && text !== shape.label && onEdit({ label: text })}
          />
        )}
      </div>
      {shape.type === "group" && (
        <div className="field">
          <label htmlFor={toneId}>look</label>
          <select
            id={toneId}
            value={shape.tone ?? "neutral"}
            onChange={(e) => onEdit({ tone: e.target.value as NonNullable<DiagramShape["tone"]> })}
          >
            {TONES.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      <button type="button" onClick={onDelete}>
        Delete {kind.toLowerCase()}
      </button>
    </>
  );
}
