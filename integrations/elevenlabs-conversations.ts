import { z } from "zod";

const conversationSummarySchema = z
  .object({
    conversation_id: z.string().trim().min(1),
    agent_id: z.string().trim().min(1).optional(),
    status: z.string().trim().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const conversationDetailSchema = z
  .object({
    conversation_id: z.string().trim().min(1),
    agent_id: z.string().trim().min(1).optional(),
    status: z.string().trim().optional(),
    transcript: z.array(z.record(z.string(), z.unknown())).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    analysis: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const conversationListSchema = z
  .object({
    conversations: z.array(conversationSummarySchema).default([]),
  })
  .passthrough();

export type ElevenLabsConversationDetail = z.infer<typeof conversationDetailSchema>;

export async function findElevenLabsConversationForTwilioCall(input: {
  apiKey: string;
  agentId: string;
  callSid: string;
  from: string;
  to: string;
  callDurationSeconds?: number;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  retryDelayMs?: number;
  now?: Date;
}) {
  const fetchImpl = input.fetchImpl ?? fetch;
  const maxAttempts = input.maxAttempts ?? 4;
  const retryDelayMs = input.retryDelayMs ?? 1_500;
  const callStartAfterUnix = estimateCallStartAfterUnix({
    callDurationSeconds: input.callDurationSeconds,
    now: input.now ?? new Date(),
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const summaries = await listRecentElevenLabsConversations({
      apiKey: input.apiKey,
      agentId: input.agentId,
      callStartAfterUnix,
      fetchImpl,
    });
    const candidate = selectBestConversationCandidate(summaries, input);

    if (candidate) {
      const detail = await getElevenLabsConversationDetail({
        apiKey: input.apiKey,
        conversationId: candidate.conversation_id,
        fetchImpl,
      });

      if ((detail.transcript?.length ?? 0) > 0) {
        return detail;
      }
    }

    if (attempt < maxAttempts && retryDelayMs > 0) {
      await delay(retryDelayMs);
    }
  }

  return null;
}

export async function listRecentElevenLabsConversations(input: {
  apiKey: string;
  agentId: string;
  callStartAfterUnix?: number;
  fetchImpl?: typeof fetch;
  pageSize?: number;
}) {
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = new URL("https://api.elevenlabs.io/v1/convai/conversations");
  url.searchParams.set("agent_id", input.agentId);
  url.searchParams.set("page_size", String(input.pageSize ?? 20));
  url.searchParams.set("summary_mode", "include");

  if (input.callStartAfterUnix !== undefined) {
    url.searchParams.set("call_start_after_unix", String(input.callStartAfterUnix));
  }

  const response = await fetchImpl(url.toString(), {
    headers: {
      accept: "application/json",
      "xi-api-key": input.apiKey,
    },
  });

  if (!response.ok) {
    return [];
  }

  const payload = conversationListSchema.parse(await response.json());

  return payload.conversations;
}

export async function getElevenLabsConversationDetail(input: {
  apiKey: string;
  conversationId: string;
  fetchImpl?: typeof fetch;
}) {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(input.conversationId)}`,
    {
      headers: {
        accept: "application/json",
        "xi-api-key": input.apiKey,
      },
    },
  );

  if (!response.ok) {
    throw new Error("Failed to fetch ElevenLabs conversation detail.");
  }

  return conversationDetailSchema.parse(await response.json());
}

function selectBestConversationCandidate(
  candidates: z.infer<typeof conversationSummarySchema>[],
  input: {
    agentId: string;
    callSid: string;
    from: string;
    to: string;
  },
) {
  if (candidates.length === 0) {
    return null;
  }

  const scored = candidates
    .map((candidate) => ({
      candidate,
      score: scoreConversationCandidate(candidate, input),
    }))
    .sort((left, right) => right.score - left.score);
  const best = scored[0];

  if (best.score > 0 || candidates.length === 1) {
    return best.candidate;
  }

  return null;
}

function scoreConversationCandidate(
  candidate: z.infer<typeof conversationSummarySchema>,
  input: {
    agentId: string;
    callSid: string;
    from: string;
    to: string;
  },
) {
  const serialized = JSON.stringify(candidate).toLowerCase();
  const callSid = input.callSid.toLowerCase();
  const from = input.from.toLowerCase();
  const to = input.to.toLowerCase();

  return [
    candidate.agent_id === input.agentId ? 10 : 0,
    candidate.status && !["processing", "initiated"].includes(candidate.status) ? 5 : 0,
    serialized.includes(callSid) ? 100 : 0,
    serialized.includes(from) ? 20 : 0,
    serialized.includes(to) ? 20 : 0,
  ].reduce((total, score) => total + score, 0);
}

function estimateCallStartAfterUnix(input: {
  callDurationSeconds?: number;
  now: Date;
}) {
  const duration = Number.isFinite(input.callDurationSeconds)
    ? input.callDurationSeconds!
    : 0;

  return Math.floor(input.now.getTime() / 1000) - duration - 15 * 60;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
