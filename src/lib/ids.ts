import { HttpError } from "@/lib/authz";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID.test(value);

/** A malformed id is simply "not found". Without this, Postgres would raise an error (a 500). */
export function assertUuid(value: string): string {
  if (!isUuid(value)) throw new HttpError(404, "not_found");
  return value;
}
