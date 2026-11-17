import Link from "next/link";
import { redirect } from "next/navigation";
import GalleryGrid from "@/components/GalleryGrid";
import { HttpError } from "@/lib/authz";
import { listGallery } from "@/modules/gallery/public";
import { normalizeTag } from "@/modules/gallery/validation";

export const metadata = { title: "Gallery · MegaFlair" };

const href = (params: Record<string, string | undefined>) => {
  const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));
  return qs.size ? `/gallery?${qs}` : "/gallery";
};

// Server-rendered, no client JavaScript: sorting, tag filtering, and paging are all plain links.
export default async function GalleryPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; tag?: string; cursor?: string }>;
}) {
  const sp = await searchParams;
  const sort = sp.sort === "likes" ? "likes" : "newest";
  const tag = sp.tag ? normalizeTag(sp.tag) : undefined;

  let page;
  try {
    page = await listGallery({ sort, tag, cursor: sp.cursor });
  } catch (e) {
    // A stale or tampered page link: start again from the first page rather than showing an error.
    if (e instanceof HttpError && e.code === "invalid_cursor") redirect(href({ sort: sp.sort, tag }));
    throw e;
  }

  const sortLink = (value: "newest" | "likes", label: string) =>
    sort === value ? (
      <strong aria-current="true">{label}</strong>
    ) : (
      <Link href={href({ sort: value === "likes" ? "likes" : undefined, tag })}>{label}</Link>
    );

  return (
    <div>
      <h1>Gallery</h1>
      <p style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <span>Sort:</span> {sortLink("newest", "Newest")} {sortLink("likes", "Most liked")}
        {tag && (
          <span data-testid="tag-filter">
            · Tag: <strong>{tag}</strong> <Link href={href({ sort: sp.sort })}>Clear</Link>
          </span>
        )}
      </p>

      {page.items.length === 0 ? (
        <p data-testid="gallery-empty">
          {tag ? "Nothing here with that tag yet." : "The gallery is empty. Be the first to submit something!"}
        </p>
      ) : (
        <GalleryGrid items={page.items} />
      )}

      {page.nextCursor && (
        <p>
          <Link href={href({ sort: sp.sort, tag, cursor: page.nextCursor })} rel="next" data-testid="next-page">
            Next page →
          </Link>
        </p>
      )}
    </div>
  );
}
