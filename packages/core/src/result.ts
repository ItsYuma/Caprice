export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Error };

type CauseBlank = "keep" | "drop";

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T>(message: string): Result<T> {
  return { ok: false, error: new Error(message) };
}

export function fromCause<T>(cause: unknown, fallback: string): Result<T> {
  return { ok: false, error: errorFrom(cause, fallback, "drop") };
}

export async function tryCatch<T>(
  promise: Promise<T>,
  fallback: string,
): Promise<Result<T>> {
  try {
    const value = await promise;

    return ok(value);
  } catch (caught) {
    return { ok: false, error: errorFrom(caught, fallback, "keep") };
  }
}

function errorFrom(cause: unknown, fallback: string, blank: CauseBlank): Error {
  const keepBlank = blank === "keep";

  if (isError(cause) && (keepBlank || cause.message.length > 0)) {
    return cause;
  }

  if (isString(cause) && (keepBlank || cause.length > 0)) {
    return new Error(cause);
  }

  return new Error(fallback);
}

function isError(value: unknown): value is Error {
  return value instanceof Error;
}

function isString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}
