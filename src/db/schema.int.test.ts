import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

// Verifies that the database itself enforces the rules the design relies on, independent of
// application code. Each test runs in a transaction that is always rolled back.

// DATABASE_URL points at the dedicated test database (set by vitest.int.config.mts).
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

class Rollback extends Error {}

type Tx = postgres.TransactionSql;
async function inTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result!: T;
  try {
    await sql.begin(async (tx) => {
      result = await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result;
}

async function seed(tx: Tx) {
  const user = async (name: string) =>
    (await tx`INSERT INTO users (email, display_name, password_hash) VALUES (${name + "@x.test"}, ${name}, 'h') RETURNING id`)[0]!
      .id as string;
  const author = await user("author");
  const other = await user("other");
  const img = (
    await tx`INSERT INTO stored_images (storage_key, mime_type, width, height, byte_size, content_hash)
             VALUES ('k1', 'image/png', 10, 10, 100, 'h') RETURNING id`
  )[0]!.id as string;
  const project = (
    await tx`INSERT INTO projects (owner_id, name, source_image_id, document) VALUES (${author}, 'p', ${img}, '{}') RETURNING id`
  )[0]!.id as string;
  const submission = (
    await tx`INSERT INTO submissions (project_id, author_id, snapshot_image_id, title)
             VALUES (${project}, ${author}, ${img}, 't') RETURNING id`
  )[0]!.id as string;
  const comment = (
    await tx`INSERT INTO comments (submission_id, author_id, body) VALUES (${submission}, ${other}, 'hi') RETURNING id`
  )[0]!.id as string;
  return { author, other, img, project, submission, comment };
}

/** Postgres error code of a rejected query, e.g. 23514 = check violation, 23505 = unique. */
async function pgCode(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe("reports", () => {
  it("require exactly one target", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const insert = (sub: string | null, com: string | null) =>
        tx.savepoint((sp) =>
          sp`INSERT INTO reports (reporter_id, submission_id, comment_id, category)
             VALUES (${s.other}, ${sub}, ${com}, 'spam')`,
        );
      expect(await pgCode(insert(null, null))).toBe("23514");
      expect(await pgCode(insert(s.submission, s.comment))).toBe("23514");
      expect(await pgCode(insert(s.submission, null))).toBeUndefined();
      expect(await pgCode(insert(null, s.comment))).toBeUndefined();
    });
  });

  it("allow one report per reporter per target", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const report = () =>
        tx.savepoint((sp) =>
          sp`INSERT INTO reports (reporter_id, submission_id, category) VALUES (${s.other}, ${s.submission}, 'spam')`,
        );
      expect(await pgCode(report())).toBeUndefined();
      expect(await pgCode(report())).toBe("23505");
    });
  });

  it("let different reporters report the same target", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const as = (who: string) =>
        tx.savepoint((sp) =>
          sp`INSERT INTO reports (reporter_id, submission_id, category) VALUES (${who}, ${s.submission}, 'spam')`,
        );
      expect(await pgCode(as(s.other))).toBeUndefined();
      expect(await pgCode(as(s.author))).toBeUndefined();
    });
  });
});

describe("submissions", () => {
  it("cannot be decided by their own author", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const decide = (by: string) =>
        tx.savepoint((sp) => sp`UPDATE submissions SET decided_by = ${by} WHERE id = ${s.submission}`);
      expect(await pgCode(decide(s.author))).toBe("23514");
      expect(await pgCode(decide(s.other))).toBeUndefined();
    });
  });

  it("start pending with zeroed counters", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const [row] = await tx`SELECT status, like_count, comment_count FROM submissions WHERE id = ${s.submission}`;
      expect(row).toMatchObject({ status: "pending", like_count: 0, comment_count: 0 });
    });
  });

  it("reject statuses outside the enum", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const code = await pgCode(
        tx.savepoint((sp) => sp`UPDATE submissions SET status = 'published' WHERE id = ${s.submission}`),
      );
      expect(code).toBe("22P02");
    });
  });
});

describe("likes", () => {
  it("allow one like per user per submission", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const like = () =>
        tx.savepoint((sp) => sp`INSERT INTO likes (user_id, submission_id) VALUES (${s.other}, ${s.submission})`);
      expect(await pgCode(like())).toBeUndefined();
      expect(await pgCode(like())).toBe("23505");
    });
  });
});

describe("users", () => {
  it("enforce unique email and display name", async () => {
    await inTx(async (tx) => {
      await seed(tx);
      const dup = (email: string, name: string) =>
        tx.savepoint((sp) => sp`INSERT INTO users (email, display_name, password_hash) VALUES (${email}, ${name}, 'h')`);
      expect(await pgCode(dup("author@x.test", "fresh"))).toBe("23505");
      expect(await pgCode(dup("fresh@x.test", "author"))).toBe("23505");
      expect(await pgCode(dup("fresh@x.test", "fresh"))).toBeUndefined();
    });
  });

  it("default to the user role and reject unknown roles", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const [row] = await tx`SELECT role FROM users WHERE id = ${s.author}`;
      expect(row?.role).toBe("user");
      const code = await pgCode(tx.savepoint((sp) => sp`UPDATE users SET role = 'guest' WHERE id = ${s.author}`));
      expect(code).toBe("22P02"); // "guest" is deliberately not a stored role
    });
  });
});

describe("referential integrity", () => {
  it("rejects a comment on a missing submission", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const code = await pgCode(
        tx.savepoint(
          (sp) =>
            sp`INSERT INTO comments (submission_id, author_id, body)
               VALUES ('00000000-0000-4000-8000-00000000dead', ${s.author}, 'x')`,
        ),
      );
      expect(code).toBe("23503");
    });
  });

  it("keeps audit entries after their target is gone (no FK on target_id)", async () => {
    await inTx(async (tx) => {
      const s = await seed(tx);
      const ghost = "00000000-0000-4000-8000-00000000beef";
      const code = await pgCode(
        tx.savepoint(
          (sp) =>
            sp`INSERT INTO moderation_actions (actor_id, action, target_type, target_id)
               VALUES (${s.other}, 'reject', 'submission', ${ghost})`,
        ),
      );
      expect(code).toBeUndefined();
    });
  });
});
