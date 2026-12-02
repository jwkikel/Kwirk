// Structured operational logging: one JSON object per line on stdout/stderr, which every log
// platform (CloudWatch, Azure Monitor, Loki, Datadog, plain `docker logs`) can filter and alert on:
//
//   {"time":"…","level":"error","event":"request_error","route":"/gallery/[id]","error":{…}}
//
// Alert on `"level":"error"` lines, or on specific `event` names (see docs/06-operations.md).
//
// What is deliberately NOT logged, because logs are widely readable and kept for a long time:
//  - query strings (password-reset and email links carry their token there);
//  - request headers and bodies (cookies, passwords);
//  - the full text of error messages: database errors append the query parameters (emails, hashes)
//    after the first line, so only the first line is kept, and it is truncated.
// No module should log user content, addresses or tokens through these functions either.

type Level = "error" | "warn" | "info";

export interface ErrorSummary {
  name: string;
  message: string;
  /** Database or system error code, such as a Postgres SQLSTATE (23505) or ECONNREFUSED. */
  code?: string;
  /** The SMTP reply code (such as 550) when a mail server refused a message. */
  responseCode?: number;
  /** Stack frames only (no message line), at most a handful. */
  stack?: string[];
}

const MAX_MESSAGE = 300;
const MAX_FRAMES = 8;

export interface DescribeOptions {
  /**
   * Leave the message out entirely. For errors whose text can contain personal data, such as an
   * SMTP rejection that quotes the recipient's address. The error name and codes are still kept.
   */
  omitMessage?: boolean;
}

export function describeError(e: unknown, options: DescribeOptions = {}): ErrorSummary {
  if (!(e instanceof Error)) {
    return { name: typeof e, message: options.omitMessage ? "" : String(e ?? "").split("\n")[0]!.slice(0, MAX_MESSAGE) };
  }
  const cause = (e as { cause?: unknown }).cause;
  const code = [e, cause].map((x) => (x as { code?: unknown } | undefined)?.code).find((c) => typeof c === "string" || typeof c === "number");
  const responseCode = (e as { responseCode?: unknown }).responseCode; // SMTP reply code, e.g. 550
  const frames = (e.stack ?? "")
    .split("\n")
    .filter((l) => /^\s+at\s/.test(l))
    .slice(0, MAX_FRAMES)
    .map((l) => l.trim());
  return {
    name: e.name,
    message: options.omitMessage ? "" : (e.message.split("\n")[0] ?? "").slice(0, MAX_MESSAGE),
    ...(code !== undefined && { code: String(code) }),
    ...(typeof responseCode === "number" && { responseCode }),
    ...(frames.length > 0 && { stack: frames }),
  };
}

/** A request path without its query string or fragment. */
export function pathOnly(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

export function logEvent(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields });
  // stderr for problems, stdout for the rest, so platforms that colour by stream agree with `level`.
  (level === "info" ? console.log : level === "warn" ? console.warn : console.error)(line);
}

/** Logs a failure as an `error` event, with a safe summary of the exception. */
export function logError(event: string, err: unknown, fields: Record<string, unknown> = {}, options: DescribeOptions = {}): void {
  logEvent("error", event, { ...fields, error: describeError(err, options) });
}
