import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const cynthiaVoiceId = "SEWXl8lPSO01tdGbWECX";

type JaneAgentConfig = {
  phone_numbers?: unknown;
  access_info?: unknown;
  branch_id?: unknown;
  main_branch_id?: unknown;
  version_id?: unknown;
  conversation_config: {
    conversation: {
      monitoring_enabled: boolean;
      monitoring_events: string[];
      client_events: string[];
    };
    turn: {
      turn_eagerness: string;
      transcribe_on_disabled_interruptions: boolean;
    };
    tts: {
      model_id: string;
      voice_id: string;
      stability: number;
    };
    agent: {
      disable_first_message_interruptions: boolean;
      prompt: {
        prompt: string;
        tools?: unknown;
        tool_ids: string[];
        built_in_tools: {
          end_call?: unknown;
        };
        knowledge_base: Array<{
          id: string;
          name: string;
          type: string;
          usage_mode?: string;
        }>;
        rag: {
          enabled: boolean;
          embedding_model: string;
        };
      };
    };
  };
  platform_settings: {
    auth: { enable_auth: boolean };
    call_limits: {
      agent_concurrency_limit: number;
      daily_limit: number;
      bursting_enabled: boolean;
    };
    privacy: {
      record_voice: boolean;
      retention_days: number;
      delete_audio: boolean;
    };
  };
};

type SupervisorToolConfig = {
  type: string;
  name: string;
  description: string;
  response_timeout_secs: number;
  disable_interruptions: boolean;
  pre_tool_speech: string;
  execution_mode: string;
  api_schema: {
    url: string;
    method: string;
    request_headers: Record<string, unknown>;
    request_body_schema: {
      required?: string[];
      properties: Record<string, Record<string, unknown>>;
    };
  };
};

function readJaneAgentConfig() {
  return JSON.parse(
    readFileSync("config/elevenlabs/jane-agent.json", "utf8"),
  ) as JaneAgentConfig;
}

function readSupervisorToolConfig() {
  return JSON.parse(
    readFileSync("config/elevenlabs/supervisor-check-tool.json", "utf8"),
  ) as SupervisorToolConfig;
}

describe("ElevenLabs Jane agent config", () => {
  it("uses the Singaporean Cynthia voice with a ConvAI-supported model", () => {
    const config = readJaneAgentConfig();

    expect(config.conversation_config.tts).toMatchObject({
      model_id: "eleven_flash_v2",
      voice_id: cynthiaVoiceId,
      stability: 0.9,
    });
  });

  it("keeps voice interruptions disabled for phone calls", () => {
    const config = readJaneAgentConfig();

    expect(config.conversation_config.turn.turn_eagerness).toBe("eager");
    expect(config.conversation_config.agent.disable_first_message_interruptions).toBe(
      true,
    );
    expect(config.conversation_config.conversation.client_events).not.toContain(
      "interruption",
    );
    expect(
      config.conversation_config.turn.transcribe_on_disabled_interruptions,
    ).toBe(false);
  });

  it("keeps Jane from ending calls herself during live demos", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt;

    expect(prompt.tools).toBeUndefined();
    expect(prompt.built_in_tools.end_call).toBeNull();
    expect(prompt.prompt).toContain("Jane never ends calls herself during the live demo");
    expect(prompt.prompt).toContain("The external Twilio supervisor is the only component allowed to terminate scam calls");
    expect(prompt.prompt).not.toContain("call the end_call tool");
  });

  it("uses a workspace webhook tool config for cached supervisor checks", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt;
    const tool = readSupervisorToolConfig();

    expect(prompt.tools).toBeUndefined();
    expect(prompt.tool_ids).toEqual([]);
    expect(tool).toMatchObject({
      type: "webhook",
      name: "supervisor_check",
      response_timeout_secs: 5,
      disable_interruptions: false,
      pre_tool_speech: "off",
      execution_mode: "immediate",
      api_schema: {
        url: "__INTERCEPTOR_SUPERVISOR_TOOL_URL__",
        method: "POST",
        request_headers: {
          "x-interceptor-webhook-secret":
            "__INTERCEPTOR_SUPERVISOR_TOOL_SECRET__",
        },
      },
    });
    expect(tool.api_schema.request_body_schema.required).toContain(
      "conversationId",
    );
    expect(tool.api_schema.request_body_schema.properties.conversationId).toMatchObject(
      {
        type: "string",
        dynamic_variable: "system__conversation_id",
      },
    );
    expect(tool.api_schema.request_body_schema.properties.callSid).toMatchObject({
      type: "string",
      dynamic_variable: "system__call_sid",
    });
  });

  it("takes low-risk messages without offering to wake or connect Nancy", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt.prompt;

    expect(prompt).toContain("Only after you have WHO, WHAT, and WHY");
    expect(prompt).toContain("I'll pass it to her caregiver");
    expect(prompt).toContain("Do not end the call yourself");
    expect(prompt).toContain("Do not say you will check whether Nancy wants to talk");
    expect(prompt).not.toContain("see if she wants to talk");
    expect(prompt).not.toContain("Let me see if she's awake");
  });

  it("does not disclose Nancy is resting before the caller asks for or references Nancy", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt.prompt;

    expect(prompt).toContain("If the caller only identifies themself");
    expect(prompt).toContain("do not mention Nancy, your aunt, that she is resting");
    expect(prompt).toContain("Only use the resting-right-now deflection");
    expect(prompt).toContain("What is this regarding?");
  });

  it("prioritizes WHO WHAT WHY extraction before decisions or hangups", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt.prompt;

    expect(prompt).toContain("Your primary job is to extract WHO, WHAT, and WHY");
    expect(prompt).toContain("Do not end the call just because the caller identified an organization");
    expect(prompt).toContain("The live reasoning supervisor decides whether a suspicious call should be ended as a scam");
    expect(prompt).toContain("Do not output TAKE_MESSAGE, FLAG, or BLOCK");
    expect(prompt).toContain("What is the message or issue?");
  });

  it("keeps Jane's live response path free of supervisor webhook calls", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt.prompt;

    expect(config.conversation_config.agent.prompt.tool_ids).toEqual([]);
    expect(prompt).toContain("## Live-call speed rule");
    expect(prompt).toContain("Do not call any safety, supervisor, webhook, or reasoning tool");
    expect(prompt).toContain("Ask the next fast WHO/WHAT/WHY extraction question");
    expect(prompt).toContain("Do not use, request, or mention any end-call tool");
    expect(prompt).not.toContain("supervisor_check");
  });

  it("enables real-time transcript monitoring events for live supervision", () => {
    const config = readJaneAgentConfig();

    expect(config.conversation_config.conversation).toMatchObject({
      monitoring_enabled: true,
      monitoring_events: expect.arrayContaining([
        "user_transcript",
        "agent_response",
        "agent_response_correction",
      ]),
    });
  });

  it("keeps workspace-specific knowledge-base IDs out of the public template", () => {
    const config = readJaneAgentConfig();
    const prompt = config.conversation_config.agent.prompt;

    expect(prompt.prompt).toContain("## Scam-signature knowledge and memory");
    expect(prompt.prompt).toContain("Never mention the knowledge base");
    expect(prompt.knowledge_base).toEqual([]);
    expect(prompt.rag).toMatchObject({
      enabled: false,
      embedding_model: "e5_mistral_7b_instruct",
    });
  });

  it("ships private-agent, bounded-usage, privacy-preserving defaults", () => {
    const config = readJaneAgentConfig();

    expect(config.platform_settings).toMatchObject({
      auth: { enable_auth: true },
      call_limits: {
        agent_concurrency_limit: 2,
        daily_limit: 50,
        bursting_enabled: false,
      },
      privacy: {
        record_voice: false,
        retention_days: 0,
        delete_audio: true,
      },
    });
  });

  it("contains no provider-export metadata tied to a live workspace", () => {
    const config = readJaneAgentConfig();

    expect(config).not.toHaveProperty("phone_numbers");
    expect(config).not.toHaveProperty("access_info");
    expect(config).not.toHaveProperty("branch_id");
    expect(config).not.toHaveProperty("main_branch_id");
    expect(config).not.toHaveProperty("version_id");
  });
});
