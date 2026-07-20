import { z } from "zod";

const ledgerEventTypes = [
  "CALL_DECISION",
  "REPORT_CREATED",
  "SIGNATURE_CREATED",
  "SIGNATURE_MATCHED",
] as const;

const ledgerPayloadSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => Object.keys(value).length > 0, {
    message: "Ledger payload must not be empty.",
  });

export const ledgerAppendRequestSchema = z
  .object({
    callId: z.string().trim().min(1).max(120).optional(),
    eventType: z.enum(ledgerEventTypes).optional(),
    previousHash: z.string().trim().min(1).max(128).default("GENESIS"),
    payload: ledgerPayloadSchema,
  })
  .strict()
  .transform((value) => ({
    previousHash: value.previousHash,
    payload: {
      ...value.payload,
      ...(value.callId ? { callId: value.callId } : {}),
      ...(value.eventType ? { eventType: value.eventType } : {}),
    },
  }));
