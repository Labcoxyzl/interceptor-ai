import { NextResponse } from "next/server";

import {
  privateMonitorResponse,
  requireMonitorAccess,
} from "@/app/api/_lib/monitor-auth";
import { fail, ok } from "@/app/api/_lib/responses";
import {
  readElevenLabsConfig,
  requestElevenLabsSignedUrl,
} from "@/integrations/elevenlabs";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const authFailure = requireMonitorAccess(request);

  if (authFailure) {
    return authFailure;
  }

  const config = readElevenLabsConfig();

  if (!config.configured) {
    return privateMonitorResponse(
      NextResponse.json(
        {
          success: false,
          error: {
            code: "ELEVENLABS_NOT_CONFIGURED",
            message: "Voice provider is not configured.",
          },
          data: {
            mode: "fallback",
            provider: "elevenlabs",
          },
        },
        { status: 200 },
      ),
    );
  }

  const signedUrl = await requestElevenLabsSignedUrl(config);

  if (!signedUrl.success) {
    return privateMonitorResponse(
      fail(
        signedUrl.code,
        "Voice provider did not return a usable signed URL.",
        502,
        {
          mode: "fallback",
          provider: "elevenlabs",
        },
      ),
    );
  }

  return privateMonitorResponse(
    ok({
      mode: "voice" as const,
      provider: "elevenlabs" as const,
      signedUrl: signedUrl.signedUrl,
    }),
  );
}
