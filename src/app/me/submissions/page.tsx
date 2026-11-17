import Link from "next/link";
import StatusBadge from "@/components/StatusBadge";
import { requirePage } from "@/modules/auth/guards";
import { listMySubmissions } from "@/modules/gallery/submissions";
import SubmissionActions from "./SubmissionActions";

export const metadata = { title: "My submissions · MegaFlair" };

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function MySubmissionsPage() {
  const actor = await requirePage("user", "/me/submissions");
  const { items } = await listMySubmissions(actor.id!, { limit: 100 });

  return (
    <div>
      <h1>My Submissions</h1>
      <p>
        Everything you've sent to the gallery, with its status. See the{" "}
        <Link href="/guidelines">content guidelines</Link>.
      </p>

      {items.length === 0 ? (
        <p data-testid="no-submissions">
          You haven't submitted anything yet. Open a project in the <Link href="/editor">editor</Link> and choose
          “Submit to gallery”.
        </p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 16, maxWidth: 760 }}>
          {items.map((s) => (
            <li
              key={s.id}
              data-testid="submission-row"
              style={{
                display: "grid",
                gridTemplateColumns: "120px 1fr",
                gap: 16,
                border: "1px solid color-mix(in srgb, CanvasText 25%, transparent)",
                borderRadius: 8,
                padding: 12,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- private, access-checked image */}
              <img
                src={s.thumbnailUrl}
                alt={`Thumbnail of ${s.title}`}
                style={{ width: 120, height: 90, objectFit: "contain", background: "#222", borderRadius: 4 }}
              />
              <div>
                <h2 style={{ fontSize: 18, margin: "0 0 4px", overflowWrap: "anywhere" }}>{s.title}</h2>
                <p style={{ margin: "0 0 4px" }}>
                  <StatusBadge status={s.status} /> <small>Submitted {fmt.format(s.submittedAt)} UTC</small>
                </p>
                {s.statusReason && (
                  <p data-testid="status-reason" style={{ margin: "0 0 8px" }}>
                    <strong>Reason:</strong> {s.statusReason}
                  </p>
                )}
                <SubmissionActions id={s.id} status={s.status} projectId={s.project?.id ?? null} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
