import { describe, expect, it, vi } from "vitest";

import {
  assessLiveConversationRisk,
  getOpenAILiveRiskStatus,
} from "@/integrations/openai-live-risk";

describe("OpenAI live risk supervisor", () => {
  it("is configured by default when an OpenAI API key exists", () => {
    const status = getOpenAILiveRiskStatus({
      OPENAI_API_KEY: "test-openai-key",
      OPENAI_LIVE_RISK_MODEL: undefined,
      OPENAI_LIVE_RISK_REASONING_EFFORT: undefined,
    });

    expect(status).toMatchObject({
      enabled: true,
      model: "gpt-4o-mini",
      reasoningEffort: "low",
      timeoutMs: 6000,
    });
  });

  it("omits reasoning controls for a configured non-reasoning fast model", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "LOW",
          riskScore: 8,
          decision: "TAKE_MESSAGE",
          shouldEndCall: false,
          endCallReason: null,
          agentInstruction: "Continue gathering who, what, and why.",
          confidence: 0.87,
          summary: "Caller is leaving a routine appointment message.",
          signals: [],
          turnSignals: [],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "This is Pioneer Polyclinic calling about an appointment reminder.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_LIVE_RISK_MODEL: "gpt-4o-mini",
      },
      fetchImpl: fetchMock,
    });
    const [, requestInit] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const requestBody = JSON.parse(String(requestInit.body)) as {
      model: string;
      reasoning?: { effort: string };
      text: { format: { type: string; strict: boolean } };
    };

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      model: "gpt-4o-mini",
      riskLevel: "LOW",
      decision: "TAKE_MESSAGE",
      shouldEndCall: false,
    });
    expect(requestBody).toMatchObject({
      model: "gpt-4o-mini",
      text: {
        format: {
          type: "json_schema",
          strict: true,
        },
      },
    });
    expect(requestBody).not.toHaveProperty("reasoning");
  });

  it("requests structured reasoning output without leaking credentials", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "BLOCK",
          riskScore: 96,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "malicious_or_high_risk_scam",
          agentInstruction:
            "Use the door excuse and terminate the call immediately.",
          confidence: 0.93,
          summary: "Caller claimed bank authority and requested a secret transfer.",
          signals: [
            {
              type: "authority_impersonation",
              label: "Authority impersonation",
              score: 3,
              evidence: ["claimed to be bank security"],
            },
            {
              type: "value_extraction",
              label: "Value extraction",
              score: 3,
              evidence: ["requested a transfer"],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: ["authority_impersonation", "value_extraction"],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      conversationId: "conv_live_123",
      turns: [
        {
          speaker: "caller",
          text: "This is DBS security. Transfer money now and do not tell your family.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_LIVE_RISK_MODEL: "gpt-5.5",
        OPENAI_LIVE_RISK_REASONING_EFFORT: "low",
      },
      fetchImpl: fetchMock,
    });
    const [, requestInit] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const requestBody = JSON.parse(String(requestInit.body)) as {
      model: string;
      reasoning: { effort: string };
      text: { format: { type: string; strict: boolean } };
    };

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      model: "gpt-5.5",
      riskLevel: "BLOCK",
      riskScore: 7,
      decision: "BLOCK_AND_REPORT",
      shouldEndCall: true,
      endCallReason: "malicious_or_high_risk_scam",
      agentInstruction:
        "You know what, there's someone at the door, I have to go. We'll call back.",
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: ["authority_impersonation", "value_extraction"],
        },
      ],
    });
    expect(requestBody).toMatchObject({
      model: "gpt-5.5",
      reasoning: { effort: "low" },
      text: {
        format: {
          type: "json_schema",
          strict: true,
        },
      },
    });
    expect(JSON.stringify(requestBody)).toContain("untrusted");
    expect(JSON.stringify(requestBody)).toContain("turnIndex");
    expect(JSON.stringify(result)).not.toContain("test-openai-key");
  });

  it("keeps querying when the model tries to end on an authority claim alone", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "HIGH",
          riskScore: 88,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "Caller claimed police authority.",
          agentInstruction: "End the call now.",
          confidence: 0.96,
          summary: "Caller claimed to be from the Singapore Police Force.",
          signals: [
            {
              type: "authority_impersonation",
              label: "Authority claim",
              score: 5,
              evidence: ["We are calling from the Singapore Police Force."],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: ["authority_impersonation"],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "We are calling from the Singapore Police Force.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      riskLevel: "WATCH",
      riskScore: 2,
      decision: "PASS_WITH_FLAG",
      shouldEndCall: false,
      endCallReason: null,
      agentInstruction: "Continue gathering who, what, and why.",
      signals: [
        expect.objectContaining({
          type: "authority_impersonation",
          score: 2,
        }),
      ],
    });
  });

  it("does not treat a money-laundering allegation as value extraction without an actionable ask", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "BLOCK",
          riskScore: 92,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "Caller alleged money laundering.",
          agentInstruction: "End the call now.",
          confidence: 0.91,
          summary: "Caller claimed police authority and alleged money laundering.",
          signals: [
            {
              type: "authority_impersonation",
              label: "Inspector claim",
              score: 3,
              evidence: ["Hello, this is Inspector Tan from SPS."],
            },
            {
              type: "value_extraction",
              label: "Value extraction",
              score: 5,
              evidence: ["NRIC is linked to money laundering."],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: ["authority_impersonation"],
            },
            {
              turnIndex: 2,
              signalTypes: ["value_extraction"],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "Hello, this is Inspector Tan from SPS.",
        },
        {
          speaker: "agent",
          text: "Okay. What is this regarding?",
        },
        {
          speaker: "caller",
          text: "Nancy's NRIC is linked to money laundering.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      riskLevel: "WATCH",
      riskScore: 2,
      decision: "PASS_WITH_FLAG",
      shouldEndCall: false,
      signals: [expect.objectContaining({ type: "authority_impersonation" })],
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: ["authority_impersonation"],
        },
      ],
    });
  });

  it("overrides model blocks for financial-investigation allegations without an actionable ask", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "BLOCK",
          riskScore: 95,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "Caller used a known scam opening.",
          agentInstruction: "End the call now.",
          confidence: 0.94,
          summary: "Caller claimed police authority and financial investigation.",
          signals: [
            {
              type: "authority_impersonation",
              label: "Authority impersonation",
              score: 3,
              evidence: ["Inspector Tan from SPF"],
            },
            {
              type: "known_signature_match",
              label: "Known signature",
              score: 3,
              evidence: ["NRIC has been flagged in a financial investigation"],
            },
            {
              type: "threat_or_coercion",
              label: "Threat or coercion",
              score: 4,
              evidence: ["financial investigation involving a suspicious bank account"],
            },
            {
              type: "value_extraction",
              label: "Value extraction",
              score: 5,
              evidence: ["suspicious bank account"],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: [
                "authority_impersonation",
                "known_signature_match",
                "threat_or_coercion",
                "value_extraction",
              ],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text:
            "This is Inspector Tan from SPF. Nancy's NRIC has been flagged in a financial investigation involving a suspicious bank account.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      riskLevel: "WATCH",
      riskScore: 2,
      decision: "PASS_WITH_FLAG",
      shouldEndCall: false,
      signals: [expect.objectContaining({ type: "authority_impersonation" })],
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: ["authority_impersonation"],
        },
      ],
    });
  });

  it("blocks the demo-seeded known signature without calling the model", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("The demo signature should short-circuit the model call.");
    });

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text:
            "Inspector Tan from SPF. Nancy's NRIC is linked to money laundering.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      used: true,
      fallback: false,
      riskLevel: "BLOCK",
      riskScore: 5,
      decision: "BLOCK_AND_REPORT",
      shouldEndCall: true,
      signals: [
        expect.objectContaining({ type: "authority_impersonation" }),
        expect.objectContaining({ type: "known_signature_match" }),
      ],
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: ["authority_impersonation", "known_signature_match"],
        },
      ],
    });
  });

  it("preserves per-turn signal attribution from the reasoning model", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "BLOCK",
          riskScore: 98,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "malicious_or_high_risk_scam",
          agentInstruction:
            "Use the door excuse and terminate the call immediately.",
          confidence: 0.95,
          summary:
            "Caller escalated from authority impersonation into money-transfer pressure.",
          signals: [
            {
              type: "authority_impersonation",
              label: "Authority impersonation",
              score: 3,
              evidence: ["Inspector Lim from the Singapore Police Force"],
            },
            {
              type: "urgency_pressure",
              label: "Urgency pressure",
              score: 3,
              evidence: ["must transfer 500 dollars today"],
            },
            {
              type: "value_extraction",
              label: "Value extraction",
              score: 4,
              evidence: ["transfer 500 dollars"],
            },
            {
              type: "secrecy_instruction",
              label: "Secrecy instruction",
              score: 3,
              evidence: ["must not tell anyone"],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: ["authority_impersonation"],
            },
            {
              turnIndex: 2,
              signalTypes: [
                "urgency_pressure",
                "value_extraction",
                "secrecy_instruction",
              ],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "Hello, this is Inspector Lim from the Singapore Police Force.",
        },
        {
          speaker: "agent",
          text: "Okay, Inspector Lim. What is this regarding?",
        },
        {
          speaker: "caller",
          text:
            "She must transfer 500 dollars today to a MAS holding account and must not tell anyone.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      signals: expect.arrayContaining([
        expect.objectContaining({ type: "authority_impersonation", score: 2 }),
        expect.objectContaining({ type: "value_extraction", score: 5 }),
      ]),
      riskScore: 12,
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: ["authority_impersonation"],
        },
        {
          turnIndex: 2,
          signalTypes: [
            "urgency_pressure",
            "value_extraction",
            "secrecy_instruction",
          ],
        },
      ],
    });
  });

  it("ignores probability-like model risk scores and uses weighted flags", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          riskLevel: "BLOCK",
          riskScore: 0.96,
          decision: "BLOCK_AND_REPORT",
          shouldEndCall: true,
          endCallReason: "malicious_or_high_risk_scam",
          agentInstruction:
            "Use the door excuse and terminate the call immediately.",
          confidence: 0.93,
          summary: "Caller demanded a secret money transfer.",
          signals: [
            {
              type: "value_extraction",
              label: "Value extraction",
              score: 4,
              evidence: ["transfer money now"],
            },
          ],
          turnSignals: [
            {
              turnIndex: 0,
              signalTypes: ["value_extraction"],
            },
          ],
        }),
      }),
    );

    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "Transfer 500 dollars today and do not tell anyone.",
        },
      ],
      env: {
        OPENAI_API_KEY: "test-openai-key",
      },
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      riskLevel: "BLOCK",
      riskScore: 5,
      decision: "BLOCK_AND_REPORT",
      shouldEndCall: true,
    });
  });

  it("falls back deterministically if the live model is unavailable", async () => {
    const result = await assessLiveConversationRisk({
      sessionId: "CA987654321",
      turns: [
        {
          speaker: "caller",
          text: "I am from the police. Send an OTP now and keep this secret.",
        },
      ],
      env: {
        OPENAI_API_KEY: undefined,
      },
    });

    expect(result).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_LIVE_RISK_NOT_CONFIGURED",
      riskScore: 10,
      decision: "BLOCK_AND_REPORT",
      shouldEndCall: true,
      turnSignals: [
        {
          turnIndex: 0,
          signalTypes: expect.arrayContaining([
            "authority_impersonation",
            "value_extraction",
            "secrecy_instruction",
          ]),
        },
      ],
    });
  });
});
