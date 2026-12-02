import Link from "next/link";
import GalleryGrid from "@/components/GalleryGrid";
import { SITE_NAME } from "@/lib/brand";
import { listGallery } from "@/modules/gallery/public";

export default async function HomePage() {
  const latest = await listGallery({ limit: 6 });

  return (
    <>
      <h1>{SITE_NAME}</h1>
      <p>Decorate your images with stamps and effects, then share them.</p>
      <p>
        <Link href="/editor">Start creating</Link>
      </p>

      {latest.items.length > 0 && (
        <section aria-labelledby="latest-heading" style={{ marginTop: 32 }}>
          <h2 id="latest-heading">Latest from the gallery</h2>
          <GalleryGrid items={latest.items} />
          <p>
            <Link href="/gallery">See the whole gallery →</Link>
          </p>
        </section>
      )}
    </>
  );
}
