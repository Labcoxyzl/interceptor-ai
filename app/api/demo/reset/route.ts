import {
  demoResetRequestSchema,
  resetDemoState,
} from "@/app/api/_lib/demo-store";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = demoResetRequestSchema.parse(await readJsonBody(request));

    return ok(resetDemoState(body));
  } catch (error) {
    return validationFailure(error);
  }
}
