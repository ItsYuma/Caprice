export type JsonRecord = {
  readonly [key: string]: JsonValue;
};

export type JsonValue =
  string | number | boolean | null | JsonRecord | readonly JsonValue[];

export function parseJsonRecord(body: string): JsonRecord | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }

  if (!isPlainObject(parsed)) {
    return undefined;
  }

  return parsed;
}

export function readArray(
  value: JsonRecord,
  key: string,
): readonly JsonValue[] {
  for (const [name, field] of Object.entries(value)) {
    if (name === key && isJsonArray(field)) {
      return field;
    }
  }

  return [];
}

export function readObject(
  value: JsonRecord,
  key: string,
): JsonRecord | undefined {
  for (const [name, field] of Object.entries(value)) {
    if (name === key && isPlainObject(field)) {
      return field;
    }
  }

  return undefined;
}

export function readString(value: JsonRecord, key: string): string | undefined {
  for (const [name, field] of Object.entries(value)) {
    if (name === key && isString(field)) {
      return field;
    }
  }

  return undefined;
}

export function readNumber(value: JsonRecord, key: string): number | undefined {
  for (const [name, field] of Object.entries(value)) {
    if (name === key && isNumber(field)) {
      return field;
    }
  }

  return undefined;
}

export function readBoolean(
  value: JsonRecord,
  key: string,
): boolean | undefined {
  for (const [name, field] of Object.entries(value)) {
    if (name === key && isBoolean(field)) {
      return field;
    }
  }

  return undefined;
}

export function isPlainObject(value: unknown): value is JsonRecord {
  return Object.prototype.toString.call(value) === "[object Object]";
}

export function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

export function isBoolean(value: unknown): value is boolean {
  return Object.prototype.toString.call(value) === "[object Boolean]";
}

export function isNumber(value: unknown): value is number {
  return (
    Object.prototype.toString.call(value) === "[object Number]" &&
    Number.isFinite(value)
  );
}

export function parseJson(text: string): JsonValue | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }

  if (parsed === null) {
    return parsed;
  }

  if (isString(parsed) || isBoolean(parsed) || isNumber(parsed)) {
    return parsed;
  }

  if (isPlainObject(parsed) || isJsonArray(parsed)) {
    return parsed;
  }

  return undefined;
}

export function compactName(text: string): string {
  let word = "";

  for (const part of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (part.length === 0 || part === "and") {
      continue;
    }

    word += part;
  }

  return word;
}
