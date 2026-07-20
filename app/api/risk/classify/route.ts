import {
  classifyTranscript,
  normalizeTranscriptInput,
  riskClassifyRequestSchema,
  toPublicRiskClassification,
} from "@/app/api/_lib/trust-engine";
import { requireMonitorAccess } from "@/app/api/_lib/monitor-auth";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";
import { classifyRiskWithOpenAI } from "@/integrations/openai-risk-classifier";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = riskClassifyRequestSchema.parse(await readJsonBody(request));

    if (body.useOptionalClassifier) {
      const authFailure = requireMonitorAccess(request);

      if (authFailure) {
        return authFailure;
      }
    }

    const deterministic = classifyTranscript({
      callId: body.callId,
      transcript: normalizeTranscriptInput({
        transcript: body.transcript,
        latestTurn: body.latestTurn,
      }),
      knownSignatureMatch: body.knownSignatureMatch,
    });
    const classifier = body.useOptionalClassifier
      ? await classifyRiskWithOpenAI({
          transcript: deterministic.redactedTranscript,
        })
      : {
          used: false as const,
          fallback: true as const,
          reason: "OPENAI_CLASSIFIER_DISABLED" as const,
        };

    return ok({
      ...toPublicRiskClassification(deterministic),
      classifier,
    });
  } catch (error) {
    return validationFailure(error);
  }
}
