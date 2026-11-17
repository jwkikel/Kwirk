// Set a user's role from the command line. This is how the first admin is created, since no
// admin exists yet to promote anyone through the app.
//
//   npm run user:set-role -- someone@example.com admin
//
// Roles: user | moderator | admin. Reads DATABASE_URL from the environment or .env.local.
import postgres from "postgres";

try {
  process.loadEnvFile(".env.local");
} catch {
  // fall back to the existing environment
}

const [email, role] = process.argv.slice(2);
const ROLES = ["user", "moderator", "admin"];

if (!email || !ROLES.includes(role)) {
  console.error("Usage: npm run user:set-role -- <email> <user|moderator|admin>");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set (see .env.example).");
  process.exit(2);
}

const sql = postgres(process.env.DATABASE_URL, { max: 1 });
try {
  const rows = await sql`
    UPDATE users SET role = ${role}
    WHERE lower(email) = ${email.trim().toLowerCase()} AND deleted_at IS NULL
    RETURNING display_name, email, role`;
  if (rows.length === 0) {
    console.error(`No active user with email ${email}.`);
    process.exit(1);
  }
  console.log(`${rows[0].display_name} <${rows[0].email}> is now: ${rows[0].role}`);
  console.log("They may need to refresh the page for the new role to show.");
} finally {
  await sql.end();
}
