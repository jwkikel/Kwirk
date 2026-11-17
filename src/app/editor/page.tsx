import { redirect } from "next/navigation";
import EditorLoader from "@/editor/EditorLoader";
import { isUuid } from "@/lib/ids";
import { getActor } from "@/modules/auth/current";

// Guest and user editor. The canvas is client-only (see EditorLoader).
//   /editor                 new work (guests: restores the local draft)
//   /editor?project=<id>    open a saved project
//   /editor?save=1          after signing in, save the restored draft to the account
export default async function EditorPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; save?: string }>;
}) {
  const sp = await searchParams;
  const actor = await getActor();
  const projectId = sp.project && isUuid(sp.project) ? sp.project : null;

  // A saved project is private: guests are sent to sign in and brought back to it.
  if (projectId && !actor.user) {
    redirect(`/sign-in?next=${encodeURIComponent(`/editor?project=${projectId}`)}`);
  }

  return <EditorLoader signedIn={!!actor.user} projectId={projectId} autoSave={sp.save === "1"} />;
}
