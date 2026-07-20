import { createHash } from "crypto";

import { canonicalJson } from "./canonical-json";

export type LedgerPayload = Record<string, unknown>;

export type LedgerEntry = {
  previousHash: string;
  payload: LedgerPayload;
  entryHash: string;
};

export function createLedgerEntry(
  payload: LedgerPayload,
  previousHash = "GENESIS",
): LedgerEntry {
  const canonicalPayload = canonicalJson(payload);
  const entryHash = createHash("sha256")
    .update(`${previousHash}${canonicalPayload}`)
    .digest("hex");

  return {
    previousHash,
    payload,
    entryHash,
  };
}
