/**
 * Structured error responses for the marketplace admin API.
 *
 * When a route handler throws (a Drizzle/SQL failure, a serialization bug, a
 * missing column after a partial deploy), Next.js would otherwise answer with a
 * generic 500 and a non-JSON body. The client then has no status or message to
 * show and falls back to the unhelpful "The request failed. Try again."
 *
 * `internalError` turns any thrown value into a clear HTTP status plus a
 * structured JSON body (`{ error, code }`) that the admin UI surfaces in its
 * retry state.
 */

/** SQLSTATE / machine code carried by `pg` and Drizzle errors (e.g. `42703`). */
function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.trim() !== "" ? code : undefined;
}

/** Raw, human-readable message carried by the thrown value. */
function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  const text = String(error ?? "").trim();
  return text !== "" ? text : "The request failed. Try again.";
}

/**
 * 500 for an unexpected server/database error. `code` is the SQLSTATE when one
 * is available (so an operator can see "42703 column does not exist"), otherwise
 * `INTERNAL_ERROR`.
 */
export function internalError(error: unknown): Response {
  return Response.json(
    { error: errorMessage(error), code: errorCode(error) ?? "INTERNAL_ERROR" },
    { status: 500, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Wraps a route handler so any thrown error becomes a structured 500 instead of
 * an unhandled exception. Handlers that already return a `Response` (including
 * the 401/403 guards) pass straight through.
 */
export function withStructuredErrors<TArgs extends unknown[]>(
  handler: (...args: TArgs) => Promise<Response>
): (...args: TArgs) => Promise<Response> {
  return async (...args: TArgs) => {
    try {
      return await handler(...args);
    } catch (error) {
      return internalError(error);
    }
  };
}
