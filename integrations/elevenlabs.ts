import { z } from "zod";

const signedUrlResponseSchema = z
  .object({
    signed_url: z.string().url().optional(),
    signedUrl: z.string().url().optional(),
  })
  .passthrough();

const ELEVENLABS_SIGNED_URL_ENDPOINT =
  "https://api.elevenlabs.io/v1/convai/conversation/get_signed_url";

export type ElevenLabsConfig =
  | {
      configured: true;
      apiKey: string;
      agentId: string;
    }
  | {
      configured: false;
      reason: "ELEVENLABS_NOT_CONFIGURED";
    };

export function readElevenLabsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ElevenLabsConfig {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  const agentId = env.ELEVENLABS_AGENT_ID?.trim();

  if (!apiKey || !agentId) {
    return {
      configured: false,
      reason: "ELEVENLABS_NOT_CONFIGURED",
    };
  }

  return {
    configured: true,
    apiKey,
    agentId,
  };
}

export async function requestElevenLabsSignedUrl(input: {
  apiKey: string;
  agentId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  const endpoint = new URL(ELEVENLABS_SIGNED_URL_ENDPOINT);
  endpoint.searchParams.set("agent_id", input.agentId);

  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, input.timeoutMs ?? 3_000);

  try {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        "xi-api-key": input.apiKey,
        accept: "application/json",
      },
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        success: false as const,
        code: "ELEVENLABS_UPSTREAM_ERROR",
      };
    }

    const payload = await response.json().catch(() => undefined);
    const parsed = signedUrlResponseSchema.safeParse(payload);
    const signedUrl = parsed.success
      ? parsed.data.signed_url ?? parsed.data.signedUrl
      : undefined;

    if (!signedUrl) {
      return {
        success: false as const,
        code: "ELEVENLABS_INVALID_RESPONSE",
      };
    }

    return {
      success: true as const,
      signedUrl,
    };
  } catch (error) {
    if (timedOut || (error instanceof Error && error.name === "AbortError")) {
      return {
        success: false as const,
        code: "ELEVENLABS_REQUEST_TIMEOUT",
      };
    }

    return {
      success: false as const,
      code: "ELEVENLABS_REQUEST_FAILED",
    };
  } finally {
    clearTimeout(timeout);
  }
}
