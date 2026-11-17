import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import GalleryGrid from "@/components/GalleryGrid";
import { HttpError } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { getAuthorProfile, listGallery } from "@/modules/gallery/public";

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const profile = isUuid(id) ? await getAuthorProfile(id) : null;
  return { title: profile ? `${profile.displayName} · MegaFlair` : "Not found · MegaFlair" };
}

export default async function AuthorPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { id } = await params;
  const { cursor } = await searchParams;
  // Only people with approved work have a profile; everyone else is a plain 404.
  const profile = isUuid(id) ? await getAuthorProfile(id) : null;
  if (!profile) notFound();

  let page;
  try {
    page = await listGallery({ authorId: profile.id, cursor });
  } catch (e) {
    if (e instanceof HttpError && e.code === "invalid_cursor") redirect(`/users/${profile.id}`);
    throw e;
  }

  return (
    <div>
      <h1 style={{ overflowWrap: "anywhere" }}>{profile.displayName}</h1>
      <p>
        Member since {fmt.format(profile.memberSince)} · {profile.approvedCount}{" "}
        {profile.approvedCount === 1 ? "piece" : "pieces"} in the gallery
      </p>
      <GalleryGrid items={page.items} />
      {page.nextCursor && (
        <p>
          <Link href={`/users/${profile.id}?cursor=${page.nextCursor}`} rel="next" data-testid="next-page">
            Next page →
          </Link>
        </p>
      )}
    </div>
  );
}
