import Link from "next/link";
import { requirePage } from "@/modules/auth/guards";
import { listProjects } from "@/modules/projects/service";
import ProjectCard from "./ProjectCard";

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function MyProjectsPage() {
  const actor = await requirePage("user", "/me/projects");
  const items = await listProjects(actor.id!);

  return (
    <div>
      <h1>My Projects</h1>
      <p>
        <Link href="/editor">Start a new project</Link>
      </p>

      {items.length === 0 ? (
        <p data-testid="no-projects">You don't have any saved projects yet. Open the editor and press Save.</p>
      ) : (
        <ul
          style={{
            listStyle: "none",
            padding: 0,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
            gap: 16,
          }}
        >
          {items.map((p) => (
            <ProjectCard
              key={p.id}
              id={p.id}
              name={p.name}
              thumbnailUrl={p.thumbnailUrl}
              updated={`${fmt.format(p.updatedAt)} UTC`}
              size={`${p.canvas.width}×${p.canvas.height}`}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
