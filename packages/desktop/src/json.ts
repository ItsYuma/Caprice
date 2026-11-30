export type JsonRecord = {
  readonly [key: string]: JsonValue;
};

export type JsonValue =
  string | number | boolean | null | JsonRecord | readonly JsonValue[];

export function isPlainObject(value: unknown): value is JsonRecord {
  return Object.prototype.toString.call(value) === "[object Object]";
}

export function isArray(value: unknown): value is readonly JsonValue[] {
  return Object.prototype.toString.call(value) === "[object Array]";
}

export function isString(value: unknown): value is string {
  return Object.prototype.toString.call(value) === "[object String]";
}

export function isNumber(value: unknown): value is number {
  return Object.prototype.toString.call(value) === "[object Number]";
}

export function isBoolean(value: unknown): value is boolean {
  return Object.prototype.toString.call(value) === "[object Boolean]";
}

export function isMessage(value: unknown): value is string {
  return isString(value);
}

export function isError(value: unknown): value is Error {
  return value instanceof Error;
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

export function readStringList(
  value: JsonRecord,
  key = "enabledGames",
): string[] | undefined {
  let items: readonly JsonValue[] | undefined;

  for (const [name, field] of Object.entries(value)) {
    if (name === key && isArray(field)) {
      items = field;
    }
  }

  if (items === undefined) {
    return undefined;
  }

  const listed: string[] = [];

  for (const item of items) {
    if (!isString(item)) {
      return undefined;
    }

    listed.push(item);
  }

  return listed;
}
