import {
  compactName,
  isJsonArray,
  parseJson,
  isPlainObject,
  isString,
  parseJsonRecord,
  readArray,
  readBoolean,
  readNumber,
  readObject,
  readString,
  type JsonRecord,
  type JsonValue,
} from "./json.ts";

export type Champion = {
  id: number;
  name: string;
  alias: string;
};

export type ChampAction = {
  id: number;
  actorCellId: number;
  championId: number;
  type: string;
  completed: boolean;
  inProgress: boolean;
};

export type ChampSelect = {
  localPlayerCellId: number;
  phase: string;
  actions: readonly ChampAction[];
};

export type ReadyCheck = {
  state: string;
  response: string;
};

export function parsePhase(body: string): string | undefined {
  const text = body.trim();

  if (text.length === 0) {
    return undefined;
  }

  const parsed = parseJson(text);

  if (isString(parsed)) {
    return phaseWord(parsed.trim());
  }

  return phaseWord(text);
}

export function parseReadyCheck(body: string): ReadyCheck | undefined {
  const record = parseJsonRecord(body);

  if (record === undefined) {
    return undefined;
  }

  const state = readString(record, "state");

  if (state === undefined || state.trim().length === 0) {
    return undefined;
  }

  return {
    state: state.trim(),
    response: readString(record, "playerResponse")?.trim() ?? "",
  };
}

export function parseChampions(body: string): readonly Champion[] {
  const parsed = parseJson(body);

  if (!isJsonArray(parsed)) {
    return [];
  }

  const champions: Champion[] = [];

  for (const item of parsed) {
    const champion = readChampion(item);

    if (champion !== undefined) {
      champions.push(champion);
    }
  }

  return champions;
}

export function findChampion(
  champions: readonly Champion[],
  query: string,
): Champion | undefined {
  const wanted = compactName(query);

  if (wanted.length === 0) {
    return undefined;
  }

  for (const champion of champions) {
    if (
      compactName(champion.name) === wanted ||
      compactName(champion.alias) === wanted
    ) {
      return champion;
    }
  }

  if (wanted.length < 3) {
    return undefined;
  }

  let found: Champion | undefined;

  for (const champion of champions) {
    const name = compactName(champion.name);
    const alias = compactName(champion.alias);
    const named = name.startsWith(wanted);
    const aliased = alias.length > 0 && alias.startsWith(wanted);

    if (!named && !aliased) {
      continue;
    }

    if (found !== undefined && found.id !== champion.id) {
      return undefined;
    }

    found = champion;
  }

  return found;
}

export function parseChampSelect(body: string): ChampSelect | undefined {
  const record = parseJsonRecord(body);

  if (record === undefined) {
    return undefined;
  }

  const localPlayerCellId = readNumber(record, "localPlayerCellId");

  if (
    localPlayerCellId === undefined ||
    !Number.isInteger(localPlayerCellId) ||
    localPlayerCellId < 0
  ) {
    return undefined;
  }

  const timer = readObject(record, "timer");
  const phase = timer === undefined ? "" : (readString(timer, "phase") ?? "");

  return {
    localPlayerCellId,
    phase,
    actions: readActions(record),
  };
}

export function openAction(
  session: ChampSelect,
  kind: "ban" | "pick",
): ChampAction | undefined {
  for (const action of session.actions) {
    if (action.actorCellId !== session.localPlayerCellId) {
      continue;
    }

    if (action.type !== kind || action.completed || !action.inProgress) {
      continue;
    }

    return action;
  }

  return undefined;
}

export function actionKindPresent(
  session: ChampSelect,
  kind: "ban" | "pick",
): boolean {
  for (const action of session.actions) {
    if (action.type === kind) {
      return true;
    }
  }

  return false;
}

function readChampion(value: JsonValue): Champion | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }

  const id = readNumber(value, "id");
  const name = readString(value, "name")?.trim() ?? "";

  if (
    id === undefined ||
    !Number.isInteger(id) ||
    id < 1 ||
    name.length === 0
  ) {
    return undefined;
  }

  return {
    id,
    name,
    alias: readString(value, "alias")?.trim() ?? "",
  };
}

function readActions(value: JsonRecord): ChampAction[] {
  const actions: ChampAction[] = [];

  for (const item of readArray(value, "actions")) {
    if (isPlainObject(item)) {
      const action = readAction(item);

      if (action !== undefined) {
        actions.push(action);
      }

      continue;
    }

    if (!isJsonArray(item)) {
      continue;
    }

    for (const inner of item) {
      if (!isPlainObject(inner)) {
        continue;
      }

      const action = readAction(inner);

      if (action !== undefined) {
        actions.push(action);
      }
    }
  }

  return actions;
}

function readAction(value: JsonRecord): ChampAction | undefined {
  const id = readNumber(value, "id");
  const actorCellId = readNumber(value, "actorCellId");
  const type = readString(value, "type")?.trim().toLowerCase() ?? "";

  if (
    id === undefined ||
    !Number.isInteger(id) ||
    id < 0 ||
    actorCellId === undefined ||
    !Number.isInteger(actorCellId) ||
    actorCellId < 0 ||
    (type !== "ban" && type !== "pick")
  ) {
    return undefined;
  }

  return {
    id,
    actorCellId,
    championId: readNumber(value, "championId") ?? 0,
    type,
    completed: readBoolean(value, "completed") ?? false,
    inProgress: readBoolean(value, "isInProgress") ?? false,
  };
}

function phaseWord(text: string): string | undefined {
  if (text.length === 0) {
    return undefined;
  }

  for (const char of text) {
    const code = char.charCodeAt(0);
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

    if (!letter) {
      return undefined;
    }
  }

  return text;
}
