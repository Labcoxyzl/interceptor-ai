import {
  createScamReportPackage,
  reportCreateRequestSchema,
} from "@/app/api/_lib/report-package";
import {
  fail,
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = reportCreateRequestSchema.parse(await readJsonBody(request));

    if (body.decision !== "BLOCK_AND_REPORT") {
      return fail(
        "REPORT_NOT_ALLOWED",
        "ScamShield-ready report packages are generated only for blocked calls.",
        409,
      );
    }

    return ok(createScamReportPackage(body));
  } catch (error) {
    return validationFailure(error);
  }
}
