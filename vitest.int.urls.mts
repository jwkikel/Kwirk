// Shared by the integration config and its global setup.
export const TEST_DB_NAME = "megaflair_test";

export const adminUrl =
  process.env.INT_ADMIN_DATABASE_URL ?? "postgres://megaflair:megaflair@localhost:5432/megaflair";

const u = new URL(adminUrl);
u.pathname = `/${TEST_DB_NAME}`;
export const testUrl = u.toString();
