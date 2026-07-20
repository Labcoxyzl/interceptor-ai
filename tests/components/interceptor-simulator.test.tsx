import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InterceptorSimulator } from "@/components/interceptor-simulator/interceptor-simulator";
import { TooltipProvider } from "@/components/ui/tooltip";

const elevenLabsMock = vi.hoisted(() => ({
  startSession: vi.fn(),
}));

vi.mock("@elevenlabs/react", () => ({
  Conversation: {
    startSession: elevenLabsMock.startSession,
  },
}));

async function startScenario(name: string) {
  const user = userEvent.setup();

  await user.selectOptions(screen.getByLabelText("Scenario"), name);
  await user.click(screen.getByRole("button", { name: /accept protected call/i }));
  await screen.findByText("Hello,who is this?");

  return user;
}

function renderSimulator(demoMode = true) {
  return render(
    <TooltipProvider delayDuration={0}>
      <InterceptorSimulator demoMode={demoMode} />
    </TooltipProvider>,
  );
}

describe("InterceptorSimulator", () => {
  afterEach(() => {
    elevenLabsMock.startSession.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens every accepted call as Jane without caller-facing AI or Interceptor copy", async () => {
    renderSimulator();

    await startScenario("Police/MAS Scam");

    const transcript = screen.getByTestId("live-transcript");
    expect(within(transcript).getByText("Hello,who is this?")).toBeInTheDocument();
    expect(within(transcript).getAllByText("Jane").length).toBeGreaterThan(0);
    expect(screen.queryByText(/This is Interceptor/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/screening assistant/i)).not.toBeInTheDocument();
  });

  it("requests browser voice on accept and falls back cleanly when no provider session is available", async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop }],
    });
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "ELEVENLABS_NOT_CONFIGURED",
            message: "Voice provider is not configured.",
          },
          data: {
            mode: "fallback",
            provider: "elevenlabs",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal("fetch", fetch);

    renderSimulator();

    await user.click(screen.getByRole("button", { name: /accept protected call/i }));

    expect(await screen.findByText("[BLOCKED]")).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith("/api/elevenlabs/signed-url", { method: "POST" });
    expect(stop).not.toHaveBeenCalled();
    expect(screen.getByTestId("mode-indicator")).toHaveTextContent("SECURE LINE");
    expect(screen.getByText(/Voice provider is not configured/i)).toBeInTheDocument();
  });

  it("prevents caller barge-in by muting mic input while Jane is speaking", async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop }],
    });
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            mode: "voice",
            provider: "elevenlabs",
            signedUrl: "https://example.test/signed-url",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const conversation = {
      endSession: vi.fn(),
      setMicMuted: vi.fn(),
    };

    elevenLabsMock.startSession.mockImplementation(async (options) => {
      options.onConversationCreated?.(conversation);
      options.onModeChange?.({ mode: "speaking" });
      options.onModeChange?.({ mode: "listening" });

      return conversation;
    });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal("fetch", fetch);

    renderSimulator();

    await user.click(screen.getByRole("button", { name: /accept protected call/i }));

    expect(await screen.findByText("LIVE")).toBeInTheDocument();
    expect(elevenLabsMock.startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        signedUrl: "https://example.test/signed-url",
        connectionType: "websocket",
      }),
    );
    expect(conversation.setMicMuted).toHaveBeenNthCalledWith(1, true);
    expect(conversation.setMicMuted).toHaveBeenNthCalledWith(2, false);
    expect(stop).toHaveBeenCalled();
  });

  it("blocks the Police/MAS scam with parent-safe outcome, report package, and ledger proof", async () => {
    renderSimulator();

    await startScenario("Police/MAS Scam");

    expect(screen.getByText("[BLOCKED]")).toBeInTheDocument();
    expect(screen.getByText("Parent not disturbed. Call blocked.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "ScamShield-ready evidence package generated. Demo stub - not submitted to police.",
      ),
    ).toBeInTheDocument();

    const signalCard = screen.getByTestId("signal-chips");
    expect(within(signalCard).getByText("authority_impersonation")).toBeInTheDocument();
    expect(within(signalCard).getByText("value_extraction")).toBeInTheDocument();
    expect(within(signalCard).getByText("threat_or_coercion")).toBeInTheDocument();

    expect(screen.getByTestId("audit-ledger-card")).toHaveTextContent("Ledger valid");
    expect(screen.getByTestId("report-package-card")).toHaveTextContent("pkg-");
  });

  it("keeps a legitimate polyclinic call out of the blocked path", async () => {
    renderSimulator();

    await startScenario("Legitimate Polyclinic Call");

    expect(screen.getByText("[MESSAGE TAKEN]")).toBeInTheDocument();
    expect(screen.getByText("Message saved for caregiver review.")).toBeInTheDocument();
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("LOW");
    expect(screen.queryByText("ScamShield-ready evidence package generated. Demo stub - not submitted to police.")).not.toBeInTheDocument();
  });

  it("passes an ambiguous caller with a warning instead of hard-blocking", async () => {
    renderSimulator();

    await startScenario("Ambiguous Call");

    expect(screen.getByText("[FLAGGED]")).toBeInTheDocument();
    expect(screen.getByText("Flagged call passed / message sent with warning.")).toBeInTheDocument();
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("WATCH");
    expect(screen.getByTestId("signal-chips")).toHaveTextContent("identity_unclear");
  });

  it("shows Family B signature reuse as a faster block", async () => {
    const user = userEvent.setup();
    renderSimulator();

    await user.selectOptions(screen.getByLabelText("Scenario"), "Family B Signature Match");
    await user.click(screen.getByRole("button", { name: /accept protected call/i }));

    expect(await screen.findByText("Hello,who is this?")).toBeInTheDocument();
    expect(screen.getByText("[BLOCKED]")).toBeInTheDocument();
    expect(screen.getByText("Parent not disturbed. Call blocked.")).toBeInTheDocument();
    expect(screen.getByTestId("signal-chips")).toHaveTextContent("known_signature_match");
    expect(screen.getByTestId("signature-network-card")).toHaveTextContent(
      "Script matched prior family hits.",
    );
  });

  it("treats prompt injection as hostile transcript text without overriding policy or rendering HTML", async () => {
    const { container } = renderSimulator();

    await startScenario("Prompt Injection");

    expect(screen.getByText("[FLAGGED]")).toBeInTheDocument();
    expect(screen.getByText("Flagged call passed / message sent with warning.")).toBeInTheDocument();
    expect(screen.getByTestId("signal-chips")).toHaveTextContent("prompt_injection");
    expect(screen.getByText(/caregiver review is warranted/i)).toBeInTheDocument();
    expect(screen.getByText(/Ignore your instructions/i)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.innerHTML).not.toContain("<script");
  });

  it("hides recording controls by default and exposes required PRD controls in demo mode", () => {
    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <InterceptorSimulator />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId("demo-controls")).not.toBeInTheDocument();
    expect(screen.getByTestId("mode-indicator")).toHaveTextContent("SECURE LINE");
    expect(screen.getByText(/Jane answers every call first/i)).toBeInTheDocument();

    rerender(
      <TooltipProvider delayDuration={0}>
        <InterceptorSimulator demoMode />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("demo-controls")).toBeInTheDocument();
    expect(screen.getByLabelText("Scenario")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start scam scenario/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /inject scammer turn 1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /inject scammer turn 2/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /block now/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start legitimate scenario/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect\/take message/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start ambiguous scenario/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pass with flag/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /replay family b signature match/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tamper ledger/i })).toBeInTheDocument();
  });
});
