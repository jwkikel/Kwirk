import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hasRole } from "@/lib/authz";
import { isUuid } from "@/lib/ids";
import { getActor } from "@/modules/auth/current";
import { getGalleryItem } from "@/modules/gallery/public";
import { hasLiked, listComments } from "@/modules/social/service";
import CommentActions from "./CommentActions";
import CommentForm from "./CommentForm";
import LikeButton from "./LikeButton";
import ReportControl from "./ReportControl";

const fmt = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

async function load(id: string) {
  // Malformed ids, unknown ids, and unapproved submissions are all the same plain 404.
  return isUuid(id) ? getGalleryItem(id) : null;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const item = await load((await params).id);
  return { title: item ? `${item.title} · MegaFlair` : "Not found · MegaFlair" };
}

const COMMENTS_PER_PAGE = 50;

export default async function GalleryItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cpage?: string }>;
}) {
  const item = await load((await params).id);
  if (!item) notFound();

  const actor = await getActor();
  const signedIn = actor.id !== null;
  const canModerate = hasRole(actor.role, "moderator");
  const cpage = Math.max(1, Math.min(2000, Number.parseInt((await searchParams).cpage ?? "1", 10) || 1));
  const [liked, thread] = await Promise.all([
    actor.id ? hasLiked(actor.id, item.id) : false,
    listComments(item.id, actor.id, { limit: COMMENTS_PER_PAGE, offset: (cpage - 1) * COMMENTS_PER_PAGE }),
  ]);
  const returnTo = `/gallery/${item.id}`;

  return (
    <article>
      <h1 style={{ overflowWrap: "anywhere" }}>{item.title}</h1>
      <p>
        by <Link href={`/users/${item.author.id}`}>{item.author.displayName}</Link> ·{" "}
        <time dateTime={item.publishedAt.toISOString()}>{fmt.format(item.publishedAt)}</time>
      </p>

      {/* eslint-disable-next-line @next/next/no-img-element -- access-checked route */}
      <img
        src={item.imageUrl}
        alt={item.title}
        width={item.width}
        height={item.height}
        style={{ maxWidth: "100%", height: "auto", background: "#222", borderRadius: 6 }}
      />

      {item.description && <p style={{ whiteSpace: "pre-wrap", maxWidth: 680 }}>{item.description}</p>}

      {item.tags.length > 0 && (
        <p data-testid="item-tags" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {item.tags.map((t) => (
            <Link key={t} href={`/gallery?tag=${encodeURIComponent(t)}`}>
              #{t}
            </Link>
          ))}
        </p>
      )}

      <LikeButton id={item.id} initialLiked={liked} initialCount={item.likeCount} signedIn={signedIn} />
      {item.author.id !== actor.id && (
        <div data-testid="report-item">
          <ReportControl kind="submission" id={item.id} signedIn={signedIn} returnTo={returnTo} />
        </div>
      )}

      <section aria-labelledby="comments-h" style={{ marginTop: 24 }}>
        <h2 id="comments-h" style={{ fontSize: 20 }}>
          Comments (<span data-testid="comment-count">{thread.commentCount}</span>)
        </h2>
        <CommentForm id={item.id} signedIn={signedIn} />
        {thread.items.length === 0 ? (
          <p data-testid="no-comments">No comments yet.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 12, maxWidth: 680 }}>
            {thread.items.map((c) => (
              <li key={c.id} data-testid="comment" data-status={c.status} style={{ borderTop: "1px solid color-mix(in srgb, CanvasText 20%, transparent)", paddingTop: 8 }}>
                {c.status === "visible" ? (
                  <>
                    <strong>{c.author.displayName}</strong> <small>{fmt.format(c.createdAt)}</small>
                    <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "4px 0" }}>{c.body}</p>
                    <CommentActions commentId={c.id} mine={c.mine} signedIn={signedIn} canModerate={canModerate} returnTo={returnTo} />
                  </>
                ) : (
                  <p data-testid="tombstone" style={{ color: "GrayText", fontStyle: "italic", margin: 0 }}>
                    {c.removedBy === "author" ? "[deleted by its author]" : "[removed by a moderator]"}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <p>
          {cpage > 1 && <Link href={`/gallery/${item.id}?cpage=${cpage - 1}`}>← Earlier comments</Link>}{" "}
          {cpage * COMMENTS_PER_PAGE < thread.total && <Link href={`/gallery/${item.id}?cpage=${cpage + 1}`}>Later comments →</Link>}
        </p>
      </section>

      <p>
        <Link href="/gallery">← Back to the gallery</Link>
      </p>
    </article>
  );
}
