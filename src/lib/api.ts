import { type Role, HttpError, requireRole } from "@/lib/authz";
import { isSameOriginRequest } from "@/lib/csrf";
import { ApiError } from "@/lib/errors";
import { logError, pathOnly } from "@/lib/log";
import { type SessionActor, getActor } from "@/modules/auth/current";

// Request parsing lives in request.ts (testable without a database); re-exported for routes.
export { ApiError };
export {
  clientIp,
  enforceLimit,
  parseBody,
  queryOf,
  readMultipart,
  readUpload,
  validateFields,
} from "@/lib/request";

interface Options {
  /** Minimum role. Use "guest" for public endpoints. */
  role: Role;
  /** Block suspended users. Default true for state-changing methods. */
  write?: boolean;
  /** Require a verified email address (public-facing actions: submit, comment, like, report). */
  verified?: boolean;
}

interface Ctx<P> {
  req: Request;
  actor: SessionActor;
  params: P;
}

export const noContent = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

/**
 * Wrap a route handler with: same-origin check, actor loading, role check, and uniform JSON
 * error mapping. Return a plain object for a 200 JSON response, or a Response for full control.
 */
export function withApi<P = Record<string, string>>(
  options: Options,
  handler: (ctx: Ctx<P>) => Promise<unknown>,
) {
  return async (req: Request, routeCtx?: { params: Promise<P> }): Promise<Response> => {
    try {
      if (!isSameOriginRequest(req.headers, req.method)) {
        throw new ApiError(403, "cross_origin", "Cross-origin requests are not allowed.");
      }
      const actor = await getActor();
      const isWrite = options.write ?? !["GET", "HEAD"].includes(req.method);
      requireRole(actor, options.role, { write: isWrite, verified: options.verified });

      const params = (routeCtx ? await routeCtx.params : {}) as P;
      const result = await handler({ req, actor, params });
      if (result instanceof Response) return result;
      return Response.json(result ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) {
      return errorResponse(e, req);
    }
  };
}

function errorResponse(e: unknown, req: Request): Response {
  if (e instanceof HttpError) {
    const api = e instanceof ApiError ? e : undefined;
    return Response.json(
      { error: { code: e.code, message: e.message, ...(api?.fields && { fields: api.fields }) } },
      { status: e.status, headers: { "Cache-Control": "no-store", ...api?.headers } },
    );
  }
  logError("api_error", e, { method: req.method, path: pathOnly(new URL(req.url).pathname) });
  return Response.json(
    { error: { code: "internal_error", message: "Something went wrong." } },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}
