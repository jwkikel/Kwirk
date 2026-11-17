import Link from "next/link";
import type { GalleryItem } from "@/modules/gallery/public";

// Server component. Thumbnails are small WebP files served through the access-checked image route.
export default function GalleryGrid({ items }: { items: GalleryItem[] }) {
  return (
    <ul
      data-testid="gallery-grid"
      style={{
        listStyle: "none",
        padding: 0,
        margin: 0,
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
        gap: 16,
      }}
    >
      {items.map((item) => (
        <li key={item.id} data-testid="gallery-card">
          <Link href={`/gallery/${item.id}`} aria-label={`${item.title} by ${item.author.displayName}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- access-checked route, already a small WebP */}
            <img
              src={item.thumbnailUrl}
              alt={item.title}
              loading="lazy"
              width={item.width}
              height={item.height}
              style={{
                width: "100%",
                height: "auto",
                aspectRatio: `${item.width} / ${item.height}`,
                background: "#222",
                borderRadius: 6,
                display: "block",
              }}
            />
          </Link>
          <div style={{ marginTop: 6 }}>
            <strong style={{ overflowWrap: "anywhere" }}>{item.title}</strong>
            <br />
            <small>
              by <Link href={`/users/${item.author.id}`}>{item.author.displayName}</Link>
            </small>
            <br />
            <small data-testid="card-counts" style={{ color: "GrayText" }}>
              <span aria-label={`${item.likeCount} likes`}>♥ {item.likeCount}</span>{" "}
              <span aria-label={`${item.commentCount} comments`}>💬 {item.commentCount}</span>
            </small>
          </div>
        </li>
      ))}
    </ul>
  );
}
