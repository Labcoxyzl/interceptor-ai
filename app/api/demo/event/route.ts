import {
  demoEventRequestSchema,
  nextDemoEvent,
} from "@/app/api/_lib/demo-store";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";
import { toPublicRiskClassification } from "@/app/api/_lib/trust-engine";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = demoEventRequestSchema.parse(await readJsonBody(request));

    const event = nextDemoEvent(body);

    return ok({
      ...event,
      risk: toPublicRiskClassification(event.risk),
    });
  } catch (error) {
    return validationFailure(error);
  }
}
