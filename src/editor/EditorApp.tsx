"use client";

import type Konva from "konva";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SITE_SLUG } from "@/lib/brand";
import { BUILTIN_EFFECTS, BUILTIN_STAMPS, STAMPS_BY_ID, visibleAssets } from "./builtin-assets";
import { EditorCanvas } from "./EditorCanvas";
import { downloadBlob, renderStageThumbnail, renderStageToBlob } from "./export";
import { ALLOWED_IMAGE_TYPES } from "./limits";
import * as H from "./history";
import SubmitDialog from "./SubmitDialog";
import { hasUnsavedChanges, useEditor } from "./store";

const panel = { border: "1px solid #444", borderRadius: 6, padding: 12, marginBottom: 12 } as const;
const row = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } as const;

interface Props {
  signedIn: boolean;
  /** Project to open (from ?project=). Null for a new piece of work. */
  projectId: string | null;
  /** From ?save=1: save the restored guest draft right after signing in. */
  autoSave: boolean;
}

export default function EditorApp({ signedIn, projectId, autoSave }: Props) {
  const router = useRouter();
  const s = useEditor();
  const doc = s.history?.present ?? null;
  const stageRef = useRef<Konva.Stage | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const booted = useRef(false);
  const [scale, setScale] = useState(1);
  const [newText, setNewText] = useState("Hello!");
  const [busy, setBusy] = useState(false);
  const dirty = hasUnsavedChanges(s);

  const [submitOpen, setSubmitOpen] = useState(false);

  // The admin-managed catalogue decides which built-in stamps and effects the palette offers.
  // Until it loads (or if it can't), everything is shown.
  const [activeAssets, setActiveAssets] = useState<Set<string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/assets")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { items?: { id: string }[] } | null) => {
        if (!cancelled && body?.items) setActiveAssets(new Set(body.items.map((i) => i.id)));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (): Promise<string | null> => {
    const stage = stageRef.current;
    if (!stage) return null;
    const id = await useEditor.getState().saveProject(() => renderStageThumbnail(stage));
    if (id && id !== projectId) router.replace(`/editor?project=${id}`);
    return id;
  };

  // What gets submitted is the saved project, so save first if anything is unsaved.
  const startSubmit = async () => {
    const st = useEditor.getState();
    if (!st.projectId || hasUnsavedChanges(st)) {
      if (!(await save())) return; // the save error is already shown
    }
    setSubmitOpen(true);
  };

  // Decide what to show: an existing project, a restored guest draft, or an empty editor.
  useEffect(() => {
    const st = useEditor.getState();
    st.setSignedIn(signedIn);

    if (projectId) {
      if (st.projectId !== projectId) void st.openProject(projectId);
      return;
    }
    if (st.projectId) {
      void st.startOver(); // navigated from a saved project to "new"
      return;
    }
    if (booted.current) return; // React strict mode runs effects twice in development
    booted.current = true;

    void (async () => {
      // A no-op when the work is already in memory (client-side navigation keeps the store).
      await useEditor.getState().restoreDraft();

      // Returning from sign-in after "Save to account": finish the save the guest asked for.
      // Decide from the store, not from whether a draft was just restored: after a client-side
      // navigation the work is already loaded.
      const st2 = useEditor.getState();
      if (autoSave && signedIn && st2.history && !st2.projectId) {
        // The preview needs the canvas to be mounted, so wait for it (up to 3 seconds).
        for (let i = 0; i < 30 && !stageRef.current; i++) await new Promise((r) => setTimeout(r, 100));
        await save();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the target project changes
  }, [projectId]);

  // Warn before leaving with work the server does not have. Guests are exempt: their work is
  // kept on the device automatically.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const st = useEditor.getState();
      if (st.signedIn && hasUnsavedChanges(st)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const saveAsGuest = async () => {
    await useEditor.getState().flushDraft(); // make sure the draft survives the sign-in trip
    router.push(`/sign-in?next=${encodeURIComponent("/editor?save=1")}`);
  };

  // Fit the canvas to the available area.
  useEffect(() => {
    if (!doc || !areaRef.current) return;
    const el = areaRef.current;
    const fit = () => {
      const w = el.clientWidth;
      const maxH = Math.max(240, window.innerHeight * 0.7);
      setScale(Math.min(1, w / doc.canvas.width, maxH / doc.canvas.height));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc?.canvas.width, doc?.canvas.height]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard shortcuts (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select")) return;
      const st = useEditor.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? st.redo() : st.undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        st.redo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && st.selectedId) {
        e.preventDefault();
        st.removeLayer(st.selectedId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const download = async () => {
    if (!doc || !stageRef.current) return;
    setBusy(true);
    try {
      downloadBlob(await renderStageToBlob(stageRef.current, doc.canvas.width), `${SITE_SLUG}.png`);
    } catch {
      useEditor.setState({ error: "Couldn't export the image." });
    } finally {
      setBusy(false);
    }
  };

  const selected = doc?.layers.find((l) => l.id === s.selectedId);

  return (
    <div>
      <h1>Editor</h1>
      <p style={{ color: "GrayText" }}>
        {signedIn ? (
          <>
            Save your work to find it again under <Link href="/me/projects">Projects</Link>.
          </>
        ) : (
          "Your work is saved on this device only. Download it, or save it to an account."
        )}
      </p>

      {s.error && (
        <div role="alert" data-testid="error-banner" style={{ ...panel, borderColor: "#c33", color: "#d33" }}>
          {s.error} <button onClick={s.clearError}>Dismiss</button>{" "}
          {signedIn && <Link href="/me/projects">My projects</Link>}
        </div>
      )}

      {s.saveError && (
        <div role="alert" data-testid="save-error" style={{ ...panel, borderColor: "#c33", color: "#d33" }}>
          {s.saveError.message}{" "}
          {s.saveError.conflict && <button onClick={() => window.location.reload()}>Reload latest</button>}
        </div>
      )}

      {!doc ? (
        <div style={panel}>
          <label>
            Choose an image to start:{" "}
            <input
              type="file"
              accept={ALLOWED_IMAGE_TYPES.join(",")}
              data-testid="file-input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void s.openFile(f);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 300px", gap: 16 }}>
          <div>
            <div style={{ ...row, marginBottom: 12 }}>
              <button onClick={s.undo} disabled={!H.canUndo(s.history!)}>
                Undo
              </button>
              <button onClick={s.redo} disabled={!H.canRedo(s.history!)}>
                Redo
              </button>
              <button onClick={download} disabled={busy}>
                {busy ? "Exporting…" : "Download PNG"}
              </button>
              <button
                onClick={async () => {
                  await s.startOver();
                  if (projectId) router.push("/editor");
                }}
              >
                {projectId ? "New project" : "Start over"}
              </button>
            </div>
            <div style={{ ...row, marginBottom: 12 }}>
              {signedIn ? (
                <>
                  <input
                    aria-label="Project name"
                    value={s.projectName}
                    maxLength={80}
                    onChange={(e) => s.setProjectName(e.target.value)}
                    style={{ width: 200 }}
                  />
                  <button onClick={() => void save()} disabled={s.saveState === "saving"}>
                    {s.saveState === "saving" ? "Saving…" : "Save"}
                  </button>
                  <span data-testid="save-status" role="status" style={{ color: "GrayText" }}>
                    {s.saveState === "saving"
                      ? "Saving…"
                      : dirty
                        ? s.projectId
                          ? "Unsaved changes"
                          : "Not saved yet"
                        : "All changes saved"}
                  </span>
                  <button onClick={() => void startSubmit()} disabled={s.saveState === "saving"}>
                    Submit to gallery
                  </button>
                </>
              ) : (
                <button onClick={() => void saveAsGuest()}>Save to account</button>
              )}
            </div>
            <div ref={areaRef} data-testid="canvas-area">
              <EditorCanvas doc={doc} stageRef={stageRef} scale={scale} />
            </div>
          </div>

          <aside>
            <section style={panel}>
              <strong>Stamps</strong>
              <div style={{ ...row, marginTop: 8 }}>
                {visibleAssets(BUILTIN_STAMPS, activeAssets).map((st) => (
                  <button
                    key={st.id}
                    title={st.name}
                    aria-label={`Add ${st.name} stamp`}
                    onClick={() => s.addStamp(st.id)}
                    style={{ fontSize: 22 }}
                  >
                    {st.glyph}
                  </button>
                ))}
              </div>
            </section>

            <section style={panel}>
              <strong>Text</strong>
              <div style={{ ...row, marginTop: 8 }}>
                <input value={newText} maxLength={200} onChange={(e) => setNewText(e.target.value)} aria-label="New text" />
                <button onClick={() => newText.trim() && s.addText(newText)}>Add</button>
              </div>
            </section>

            <section style={panel}>
              <strong>Effects</strong>
              {visibleAssets(BUILTIN_EFFECTS, activeAssets, new Set(doc.effects.map((e) => e.assetId))).map((fx) => {
                const inst = doc.effects.find((e) => e.assetId === fx.id);
                return (
                  <div key={fx.id} style={{ marginTop: 8 }}>
                    <label>
                      <input type="checkbox" checked={!!inst} onChange={() => s.toggleEffect(fx.id)} /> {fx.label}
                    </label>
                    {inst &&
                      fx.params.map((p) => (
                        <div key={p.key} style={{ ...row, marginLeft: 24 }}>
                          <span style={{ width: 70 }}>{p.label}</span>
                          <input
                            type="range"
                            min={p.min}
                            max={p.max}
                            step={p.step}
                            value={typeof inst.params[p.key] === "number" ? (inst.params[p.key] as number) : p.default}
                            aria-label={`${fx.label} ${p.label}`}
                            onChange={(e) => s.setEffectParam(fx.id, p.key, Number(e.target.value))}
                          />
                        </div>
                      ))}
                  </div>
                );
              })}
            </section>

            <section style={panel}>
              <strong>Layers</strong>
              {doc.layers.length === 0 && <p style={{ color: "#888" }}>Add a stamp or some text.</p>}
              <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
                {[...doc.layers].reverse().map((l) => (
                  <li
                    key={l.id}
                    style={{ ...row, marginBottom: 4, fontWeight: l.id === s.selectedId ? 700 : 400 }}
                  >
                    <button onClick={() => s.select(l.id)} style={{ flex: 1, textAlign: "left" }}>
                      {l.type === "stamp" ? (STAMPS_BY_ID.get(l.assetId)?.glyph ?? "❓") : `“${l.text.slice(0, 18)}”`}
                    </button>
                    <button onClick={() => s.moveLayer(l.id, "up")} aria-label="Bring forward">
                      ↑
                    </button>
                    <button onClick={() => s.moveLayer(l.id, "down")} aria-label="Send backward">
                      ↓
                    </button>
                    <button onClick={() => s.removeLayer(l.id)} aria-label="Delete layer">
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
              {selected?.type === "text" && (
                <div style={{ marginTop: 8 }}>
                  <div style={row}>
                    <input
                      value={selected.text}
                      maxLength={200}
                      aria-label="Selected text"
                      onChange={(e) => s.editText(selected.id, { text: e.target.value })}
                    />
                    <input
                      type="color"
                      value={selected.color}
                      aria-label="Text color"
                      onChange={(e) => s.editText(selected.id, { color: e.target.value })}
                    />
                  </div>
                  <div style={row}>
                    <span>Size</span>
                    <input
                      type="range"
                      min={8}
                      max={200}
                      value={selected.fontSize}
                      aria-label="Text size"
                      onChange={(e) => s.editText(selected.id, { fontSize: Number(e.target.value) })}
                    />
                  </div>
                </div>
              )}
            </section>
          </aside>
        </div>
      )}

      {submitOpen && s.projectId && doc && (
        <SubmitDialog
          projectId={s.projectId}
          defaultTitle={s.projectName === "Untitled" ? "" : s.projectName}
          canvasWidth={doc.canvas.width}
          getStage={() => stageRef.current}
          onClose={() => setSubmitOpen(false)}
        />
      )}
    </div>
  );
}
