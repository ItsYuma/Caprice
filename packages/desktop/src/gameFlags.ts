import { isPlainObject, isString, readStringList } from "./json.ts";

export type EnabledGames = {
  readonly enabledGames: readonly string[];
};

export function readDetectedIds(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isStringList(parsed)) {
      return [];
    }

    return parsed;
  } catch {
    return [];
  }
}

export function hasEnabledGames(value: unknown): value is EnabledGames {
  if (!isPlainObject(value)) {
    return false;
  }

  return readStringList(value, "enabledGames") !== undefined;
}

export function readEnabledGames(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (!hasEnabledGames(parsed)) {
      return [];
    }

    return parsed.enabledGames;
  } catch {
    return [];
  }
}

export function readEnabledGamesFromValue(
  value: EnabledGames | string,
): readonly string[] {
  if (isString(value)) {
    return readEnabledGames(value);
  }

  return value.enabledGames;
}

function isStringList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }

  for (const item of value) {
    if (!isString(item)) {
      return false;
    }
  }

  return true;
}
