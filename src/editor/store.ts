"use client";

import { create } from "zustand";
import { ApiRequestError, apiFetch } from "@/lib/client-api";
import { EFFECTS_BY_ID, defaultParams } from "./builtin-assets";
import { type ProjectDocument, emptyDocument, projectDocumentSchema } from "./document";
import { clearGuestDraft, loadGuestDraft, saveGuestDraft } from "./guest-store";
import * as H from "./history";
import { loadImageFile } from "./image-utils";
import * as ops from "./ops";

interface ApiProject {
  id: string;
  name: string;
  version: number;
  sourceImageId: string;
  sourceImageUrl: string;
  document: unknown;
}

export type SaveState = "idle" | "saving" | "saved";

interface EditorState {
  history: H.History<ProjectDocument> | null;
  sourceBlob: Blob | null;
  sourceUrl: string | null;
  selectedId: string | null;
  error: string | null;

  // Server-side project state. All null/default until the work is saved to an account.
  signedIn: boolean;
  projectId: string | null;
  version: number | null;
  projectName: string;
  sourceImageId: string | null; // set once the source image has been uploaded
  savedKey: string | null; // what the server has, to tell whether there are unsaved changes
  saveState: SaveState;
  saveError: { message: string; conflict: boolean } | null;

  setSignedIn(signedIn: boolean): void;
  openFile(file: File): Promise<void>;
  openProject(id: string): Promise<void>;
  saveProject(makeThumbnail?: () => Promise<Blob>): Promise<string | null>;
  setProjectName(name: string): void;
  restoreDraft(): Promise<boolean>;
  flushDraft(): Promise<void>;
  startOver(): Promise<void>;
  clearError(): void;

  select(id: string | null): void;
  undo(): void;
  redo(): void;

  addStamp(assetId: string): void;
  addText(text: string): void;
  moveTo(id: string, patch: Parameters<typeof ops.updateTransform>[2]): void;
  editText(id: string, patch: Parameters<typeof ops.updateText>[2]): void;
  removeLayer(id: string): void;
  moveLayer(id: string, dir: "up" | "down"): void;

  toggleEffect(assetId: string): void;
  setEffectParam(assetId: string, key: string, value: number): void;
}

const uid = () => crypto.randomUUID();
const stateKey = (doc: ProjectDocument, name: string) => JSON.stringify([doc, name]);
const NO_PROJECT = {
  projectId: null,
  version: null,
  projectName: "Untitled",
  sourceImageId: null,
  savedKey: null,
  saveState: "idle" as SaveState,
  saveError: null,
};

async function upload(path: string, blob: Blob, method: "POST" | "PUT"): Promise<{ id?: string }> {
  const formData = new FormData();
  formData.append("file", blob, "image");
  const res = await apiFetch<{ image?: { id: string } }>(path, { method, formData });
  return { id: res?.image?.id };
}

export const useEditor = create<EditorState>()((set, get) => {
  /** Apply a pure document op and record it in history. */
  const edit = (fn: (doc: ProjectDocument) => ProjectDocument, key?: string) => {
    const h = get().history;
    if (!h) return;
    set({ history: H.push(h, fn(h.present), { key }) });
  };

  const setSource = (blob: Blob) => {
    const prev = get().sourceUrl;
    if (prev) URL.revokeObjectURL(prev);
    return { sourceBlob: blob, sourceUrl: URL.createObjectURL(blob) };
  };

  return {
    history: null,
    sourceBlob: null,
    sourceUrl: null,
    selectedId: null,
    error: null,
    signedIn: false,
    ...NO_PROJECT,

    setSignedIn: (signedIn) => set({ signedIn }),

    async openFile(file) {
      try {
        const img = await loadImageFile(file);
        set({
          ...setSource(img.blob),
          history: H.createHistory(emptyDocument(img.width, img.height)),
          selectedId: null,
          error: null,
          ...NO_PROJECT, // a new image is a new project
        });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : "Couldn't open that image." });
      }
    },

    async openProject(id) {
      try {
        const { project } = await apiFetch<{ project: ApiProject }>(`/me/projects/${id}`);
        const parsed = projectDocumentSchema.safeParse(project.document);
        if (!parsed.success) throw new Error("This project's data is invalid and can't be opened.");
        const res = await fetch(project.sourceImageUrl, { credentials: "same-origin" });
        if (!res.ok) throw new Error("This project's image couldn't be loaded.");
        const blob = await res.blob();
        set({
          ...setSource(blob),
          history: H.createHistory(parsed.data),
          selectedId: null,
          error: null,
          projectId: project.id,
          version: project.version,
          projectName: project.name,
          sourceImageId: project.sourceImageId,
          savedKey: stateKey(parsed.data, project.name),
          saveState: "saved",
          saveError: null,
        });
      } catch (e) {
        set({
          error:
            e instanceof ApiRequestError && e.status === 404
              ? "That project doesn't exist, or it isn't yours."
              : e instanceof Error
                ? e.message
                : "Couldn't open that project.",
        });
      }
    },

    async saveProject(makeThumbnail) {
      const s = get();
      if (!s.history || !s.sourceBlob || s.saveState === "saving") return null;
      set({ saveState: "saving", saveError: null });

      const doc = s.history.present;
      const name = s.projectName.trim() || "Untitled";
      try {
        // Upload the source image once; a retry after a failed save reuses it.
        let sourceImageId = s.sourceImageId;
        if (!sourceImageId) {
          sourceImageId = (await upload("/me/images", s.sourceBlob, "POST")).id ?? null;
          if (!sourceImageId) throw new Error("The image upload failed.");
          set({ sourceImageId });
        }

        const { project } = s.projectId
          ? await apiFetch<{ project: ApiProject }>(`/me/projects/${s.projectId}`, {
              method: "PUT",
              headers: { "If-Match": `"${s.version}"` },
              body: { name, document: doc },
            })
          : await apiFetch<{ project: ApiProject }>("/me/projects", {
              method: "POST",
              body: { name, sourceImageId, document: doc },
            });

        set({
          projectId: project.id,
          version: project.version,
          projectName: project.name,
          // Key on what was saved, so edits made while the request was in flight stay "unsaved".
          savedKey: stateKey(doc, project.name),
        });
        if (!s.projectId) await clearGuestDraft().catch(() => undefined); // the draft is now a project

        // The preview is a nicety: its failure must not fail the save. Stay in "saving" until it
        // finishes, so leaving the page right after "saved" never loses the preview.
        if (makeThumbnail) {
          try {
            await upload(`/me/projects/${project.id}/thumbnail`, await makeThumbnail(), "PUT");
          } catch {
            /* ignore */
          }
        }
        set({ saveState: "saved" });
        return project.id;
      } catch (e) {
        const conflict = e instanceof ApiRequestError && e.code === "version_conflict";
        set({
          saveState: "idle",
          saveError: {
            conflict,
            message: e instanceof Error ? e.message : "Couldn't save the project.",
          },
        });
        return null;
      }
    },

    setProjectName: (projectName) => set({ projectName }),

    async restoreDraft() {
      if (get().history) return false;
      try {
        const draft = await loadGuestDraft();
        if (!draft) return false;
        const parsed = projectDocumentSchema.safeParse(draft.document);
        if (!parsed.success || !(draft.sourceImage instanceof Blob)) return false; // corrupt draft
        set({ ...setSource(draft.sourceImage), history: H.createHistory(parsed.data), selectedId: null, ...NO_PROJECT });
        return true;
      } catch {
        // IndexedDB can be unavailable (private mode); the editor still works without persistence.
        return false;
      }
    },

    /** Write the local draft now rather than waiting for the debounce (before leaving the page). */
    async flushDraft() {
      const { history, sourceBlob } = get();
      if (!history || !sourceBlob) return;
      await saveGuestDraft({ document: history.present, sourceImage: sourceBlob }).catch(() => undefined);
    },

    async startOver() {
      const prev = get().sourceUrl;
      if (prev) URL.revokeObjectURL(prev);
      set({ history: null, sourceBlob: null, sourceUrl: null, selectedId: null, ...NO_PROJECT });
      await clearGuestDraft().catch(() => undefined);
    },

    clearError: () => set({ error: null }),

    select: (id) => set({ selectedId: id }),
    undo() {
      const h = get().history;
      if (h) set({ history: H.undo(h), selectedId: null });
    },
    redo() {
      const h = get().history;
      if (h) set({ history: H.redo(h), selectedId: null });
    },

    addStamp(assetId) {
      const id = uid();
      edit((d) =>
        ops.addStamp(d, { id, assetId, x: d.canvas.width / 2 - 48, y: d.canvas.height / 2 - 48 }),
      );
      if (get().history?.present.layers.some((l) => l.id === id)) set({ selectedId: id });
    },
    addText(text) {
      const id = uid();
      edit((d) => ops.addText(d, { id, text, x: d.canvas.width / 4, y: d.canvas.height / 2 }));
      if (get().history?.present.layers.some((l) => l.id === id)) set({ selectedId: id });
    },
    moveTo: (id, patch) => edit((d) => ops.updateTransform(d, id, patch)),
    editText: (id, patch) => edit((d) => ops.updateText(d, id, patch), `text:${id}`),
    removeLayer(id) {
      edit((d) => ops.removeLayer(d, id));
      if (get().selectedId === id) set({ selectedId: null });
    },
    moveLayer: (id, dir) => edit((d) => ops.moveLayer(d, id, dir)),

    toggleEffect(assetId) {
      const spec = EFFECTS_BY_ID.get(assetId);
      if (!spec) return;
      edit((d) =>
        d.effects.some((e) => e.assetId === assetId)
          ? ops.removeEffect(d, assetId)
          : ops.addEffect(d, { id: uid(), assetId, params: defaultParams(spec) }),
      );
    },
    setEffectParam: (assetId, key, value) =>
      edit((d) => ops.setEffectParams(d, assetId, { [key]: value }), `effect:${assetId}:${key}`),
  };
});

/** True when the editor holds work the server does not have. */
export function hasUnsavedChanges(s: Pick<EditorState, "history" | "projectName" | "savedKey">): boolean {
  if (!s.history) return false;
  return s.savedKey === null || stateKey(s.history.present, s.projectName) !== s.savedKey;
}

// Autosave guest work to IndexedDB (debounced). Only for work that is not yet a saved project:
// saved projects live on the server, and must not overwrite the local draft.
if (typeof window !== "undefined") {
  let timer: ReturnType<typeof setTimeout> | undefined;
  useEditor.subscribe((state, prev) => {
    if (state.history?.present === prev.history?.present && state.sourceBlob === prev.sourceBlob) return;
    clearTimeout(timer);
    const { history, sourceBlob, projectId } = state;
    if (!history || !sourceBlob || projectId) return;
    timer = setTimeout(() => {
      if (useEditor.getState().projectId) return;
      saveGuestDraft({ document: history.present, sourceImage: sourceBlob }).catch(() => undefined);
    }, 500);
  });
}
