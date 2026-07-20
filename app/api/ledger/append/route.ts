import { createLedgerEntry } from "@/app/api/_lib/ledger";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";
import { ledgerAppendRequestSchema } from "@/app/api/_lib/schemas";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = ledgerAppendRequestSchema.parse(await readJsonBody(request));

    return ok({
      ...createLedgerEntry(body.payload, body.previousHash),
      valid: true,
    });
  } catch (error) {
    return validationFailure(error);
  }
}
