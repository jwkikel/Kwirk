import { HttpError } from "@/lib/authz";

/** An HttpError that can carry per-field messages and extra response headers. */
export class ApiError extends HttpError {
  constructor(
    status: HttpError["status"],
    code: string,
    message?: string,
    public fields?: Record<string, string>,
    public headers?: Record<string, string>,
  ) {
    super(status, code, message);
  }
}
