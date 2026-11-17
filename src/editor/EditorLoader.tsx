"use client";

import dynamic from "next/dynamic";

// Konva needs the browser (canvas), so the editor is never rendered on the server.
const EditorApp = dynamic(() => import("./EditorApp"), {
  ssr: false,
  loading: () => <p>Loading editor…</p>,
});

export default function EditorLoader(props: { signedIn: boolean; projectId: string | null; autoSave: boolean }) {
  return <EditorApp {...props} />;
}
