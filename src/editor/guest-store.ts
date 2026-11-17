import { openDB } from "idb";
import type { ProjectDocument } from "./document";

// Guest work lives in the browser only (IndexedDB) and is promoted to a PROJECT on sign-in.
// This is also how a draft survives the sign-in redirect (docs/01: the guest-to-account handoff).

interface GuestDraft {
  document: ProjectDocument;
  sourceImage: Blob;
  updatedAt: number;
}

const DB_NAME = "megaflair-guest";
const STORE = "drafts";
const CURRENT = "current";

const dbPromise = () =>
  openDB(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore(STORE);
    },
  });

export async function saveGuestDraft(draft: Omit<GuestDraft, "updatedAt">): Promise<void> {
  const db = await dbPromise();
  await db.put(STORE, { ...draft, updatedAt: Date.now() }, CURRENT);
}

export async function loadGuestDraft(): Promise<GuestDraft | undefined> {
  const db = await dbPromise();
  return db.get(STORE, CURRENT);
}

export async function clearGuestDraft(): Promise<void> {
  const db = await dbPromise();
  await db.delete(STORE, CURRENT);
}
