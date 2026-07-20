import {
  signatureUpsertRequestSchema,
  upsertScamSignature,
} from "@/app/api/_lib/signature-store";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = signatureUpsertRequestSchema.parse(await readJsonBody(request));

    return ok(upsertScamSignature(body));
  } catch (error) {
    return validationFailure(error);
  }
}
