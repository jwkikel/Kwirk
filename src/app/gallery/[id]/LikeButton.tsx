"use client";

import Link from "next/link";
import { useState } from "react";
import { FormError, useHydrated } from "@/components/form";
import { ApiRequestError, apiFetch } from "@/lib/client-api";

interface Props {
  id: string;
  initialLiked: boolean;
  initialCount: number;
  signedIn: boolean;
}

export default function LikeButton({ id, initialLiked, initialCount, signedIn }: Props) {
  const ready = useHydrated();
  const [liked, setLiked] = useState(initialLiked);
  const [count, setCount] = useState(initialCount);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function toggle() {
    setBusy(true);
    setError(undefined);
    try {
      const res = await apiFetch<{ liked: boolean; likeCount: number }>(`/gallery/${id}/like`, {
        method: liked ? "DELETE" : "PUT",
      });
      setLiked(res.liked);
      setCount(res.likeCount);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) {
    return (
      <p>
        <span data-testid="like-count">♥ {count}</span> ·{" "}
        <Link href={`/sign-in?next=${encodeURIComponent(`/gallery/${id}`)}`}>Sign in to like</Link>
      </p>
    );
  }

  return (
    <p>
      <button aria-pressed={liked} disabled={busy || !ready} onClick={() => void toggle()} data-testid="like-button">
        {liked ? "♥ Liked" : "♡ Like"}
      </button>{" "}
      <span data-testid="like-count">{count}</span>
      <FormError>{error}</FormError>
    </p>
  );
}
