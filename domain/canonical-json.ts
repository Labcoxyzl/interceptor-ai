import type { JsonValue } from "./types";

type JsonRecord = { [key: string]: JsonValue };

const isPlainObject = (value: JsonValue): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sortRecursively = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((item) => sortRecursively(item));
  }

  if (!isPlainObject(value)) {
    return value;
  }

  return Object.keys(value)
    .sort()
    .reduce<JsonRecord>((sorted, key) => {
      return {
        ...sorted,
        [key]: sortRecursively(value[key]),
      };
    }, {});
};

export const canonicalize = (value: JsonValue): JsonValue => sortRecursively(value);

export const canonicalJson = (value: JsonValue): string =>
  JSON.stringify(canonicalize(value));
