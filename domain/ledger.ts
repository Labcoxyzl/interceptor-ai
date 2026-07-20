import { createHash } from "node:crypto";

import { canonicalJson } from "./canonical-json";
import type { JsonValue, LedgerEntry, LedgerEventType } from "./types";

export type AppendLedgerEntryInput = {
  id: string;
  familyId: string;
  callId: string;
  timestamp: string;
  eventType: LedgerEventType;
  payload: JsonValue;
};

export type AppendLedgerEntryResult = {
  entry: LedgerEntry;
  entries: LedgerEntry[];
};

export type LedgerValidationResult = {
  valid: boolean;
  invalidEntryId: string | null;
};

export const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

const calculatePayloadHash = (payload: JsonValue): string =>
  sha256(canonicalJson(payload));

const calculateEntryHash = (
  previousHash: string | null,
  payload: JsonValue,
): string => sha256(`${previousHash ?? ""}${canonicalJson(payload)}`);

export const appendLedgerEntry = (
  entries: LedgerEntry[],
  input: AppendLedgerEntryInput,
): AppendLedgerEntryResult => {
  const previousHash = entries.at(-1)?.entryHash ?? null;
  const entry: LedgerEntry = {
    id: input.id,
    familyId: input.familyId,
    callId: input.callId,
    timestamp: input.timestamp,
    eventType: input.eventType,
    payload: input.payload,
    payloadHash: calculatePayloadHash(input.payload),
    previousHash,
    entryHash: calculateEntryHash(previousHash, input.payload),
  };

  return {
    entry,
    entries: [...entries, entry],
  };
};

export const validateLedgerChain = (
  entries: LedgerEntry[],
): LedgerValidationResult => {
  for (const [index, entry] of entries.entries()) {
    const expectedPreviousHash = index === 0 ? null : entries[index - 1].entryHash;
    const expectedPayloadHash = calculatePayloadHash(entry.payload);
    const expectedEntryHash = calculateEntryHash(
      expectedPreviousHash,
      entry.payload,
    );

    if (
      entry.previousHash !== expectedPreviousHash ||
      entry.payloadHash !== expectedPayloadHash ||
      entry.entryHash !== expectedEntryHash
    ) {
      return {
        valid: false,
        invalidEntryId: entry.id,
      };
    }
  }

  return {
    valid: true,
    invalidEntryId: null,
  };
};
