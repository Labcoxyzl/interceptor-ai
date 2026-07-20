import {
  classifyTranscript,
  decisionEvaluateRequestSchema,
  evaluateDecision,
  normalizeTranscriptInput,
  toPublicRiskClassification,
} from "@/app/api/_lib/trust-engine";
import {
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = decisionEvaluateRequestSchema.parse(await readJsonBody(request));
    const suppliedRisk = body.risk ?? body.riskClassification;
    const signatureMatched =
      body.knownSignatureMatch ??
      (typeof body.signatureMatch === "boolean"
        ? body.signatureMatch
        : body.signatureMatch?.matched);
    const computedRisk = suppliedRisk
      ? undefined
      : classifyTranscript({
        callId: body.callId,
        transcript: normalizeTranscriptInput({
          transcript: body.transcript,
          latestTurn: body.latestTurn,
        }),
        knownSignatureMatch: signatureMatched,
      });
    const risk = suppliedRisk ?? computedRisk!;
    const decision = evaluateDecision({
      callId: body.callId,
      risk,
      safeCallMode: body.safeCallMode,
    });

    return ok({
      ...decision,
      risk: computedRisk ? toPublicRiskClassification(computedRisk) : risk,
    });
  } catch (error) {
    return validationFailure(error);
  }
}
