"use client";

import type Konva from "konva";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Image as KImage, Layer, Stage, Text, Transformer } from "react-konva";
import { STAMPS_BY_ID } from "./builtin-assets";
import type { ProjectDocument } from "./document";
import { getEffect } from "./effects";
import "./konva-effects"; // registers built-in effects
import { useEditor } from "./store";

export const STAMP_FONT_SIZE = 96;

function useImage(url: string | null): HTMLImageElement | null {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!url) {
      setImage(null);
      return;
    }
    let cancelled = false;
    const img = new window.Image();
    img.onload = () => !cancelled && setImage(img);
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);
  return image;
}

function BaseImage({ image, doc }: { image: HTMLImageElement; doc: ProjectDocument }) {
  const ref = useRef<Konva.Image>(null);
  const effectsKey = JSON.stringify(doc.effects);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.clearCache();
    node.filters([]);
    for (const inst of doc.effects) getEffect(inst.assetId)?.apply({ target: node }, inst.params);
    if ((node.filters() ?? []).length > 0) node.cache();
    node.getLayer()?.batchDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effectsKey captures doc.effects
  }, [image, effectsKey]);

  return <KImage ref={ref} image={image} width={doc.canvas.width} height={doc.canvas.height} listening={false} />;
}

export function EditorCanvas({
  doc,
  stageRef,
  scale,
}: {
  doc: ProjectDocument;
  stageRef: RefObject<Konva.Stage | null>;
  scale: number;
}) {
  const sourceUrl = useEditor((s) => s.sourceUrl);
  const selectedId = useEditor((s) => s.selectedId);
  const select = useEditor((s) => s.select);
  const moveTo = useEditor((s) => s.moveTo);
  const image = useImage(sourceUrl);
  const trRef = useRef<Konva.Transformer>(null);

  // Attach the transformer to the selected node.
  useEffect(() => {
    const tr = trRef.current;
    const stage = stageRef.current;
    if (!tr || !stage) return;
    const node = selectedId ? stage.findOne((n: Konva.Node) => n.id() === selectedId) : undefined;
    tr.nodes(node ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selectedId, doc.layers, stageRef]);

  if (!image) return null;

  return (
    <Stage
      ref={stageRef}
      width={Math.round(doc.canvas.width * scale)}
      height={Math.round(doc.canvas.height * scale)}
      scaleX={scale}
      scaleY={scale}
      onMouseDown={(e) => e.target === e.target.getStage() && select(null)}
      onTouchStart={(e) => e.target === e.target.getStage() && select(null)}
      style={{ background: "#222", boxShadow: "0 0 0 1px #444" }}
    >
      <Layer>
        <BaseImage image={image} doc={doc} />
        {doc.layers.map((layer) => {
          const common = {
            id: layer.id,
            x: layer.transform.x,
            y: layer.transform.y,
            rotation: layer.transform.rotation,
            scaleX: layer.transform.scaleX,
            scaleY: layer.transform.scaleY,
            opacity: layer.transform.opacity,
            draggable: true,
            onClick: () => select(layer.id),
            onTap: () => select(layer.id),
            onDragStart: () => select(layer.id),
            onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) =>
              moveTo(layer.id, { x: e.target.x(), y: e.target.y() }),
            onTransformEnd: (e: Konva.KonvaEventObject<Event>) => {
              const n = e.target;
              moveTo(layer.id, {
                x: n.x(),
                y: n.y(),
                rotation: n.rotation(),
                scaleX: n.scaleX(),
                scaleY: n.scaleY(),
              });
            },
          };
          return layer.type === "stamp" ? (
            <Text
              key={layer.id}
              {...common}
              text={STAMPS_BY_ID.get(layer.assetId)?.glyph ?? "❓"}
              fontSize={STAMP_FONT_SIZE}
            />
          ) : (
            <Text key={layer.id} {...common} text={layer.text} fontSize={layer.fontSize} fill={layer.color} />
          );
        })}
        <Transformer ref={trRef} rotateEnabled keepRatio />
      </Layer>
    </Stage>
  );
}
