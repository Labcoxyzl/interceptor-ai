"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";

import { CallSimulator } from "@/components/call-simulator/call-simulator";
import { CaregiverDashboard } from "@/components/dashboard/dashboard";
import {
  JANE_OPENER,
  createInitialSimulatorState,
  declineCall,
  demoScenarios,
  endCall,
  injectCallerTurn,
  markVoiceConnected,
  markVoiceConnecting,
  runScenario,
  runScenarioById,
  runScriptedFallback,
  selectScenario,
  startScenarioById,
  tamperLedger,
  toggleMute,
} from "./demo-fixtures";

interface InterceptorSimulatorProps {
  demoMode?: boolean;
}

type BrowserVoiceConversation = {
  endSession?: () => Promise<void> | void;
  setMicMuted?: (isMuted: boolean) => void;
};

type BrowserVoiceMode = "speaking" | "listening";

type VoiceSessionResponse = {
  success?: boolean;
  error?: {
    message?: string;
  };
  data?: {
    mode?: "voice" | "fallback";
    signedUrl?: string;
  };
};

const stopMicrophoneProbe = (stream: MediaStream): void => {
  stream.getTracks().forEach((track) => track.stop());
};

const voiceFallbackReason = (error: unknown): string => {
  const message =
    error instanceof Error && error.message
      ? error.message
      : "Live voice session unavailable.";

  return `${message} Jane is screening this call locally.`;
};

async function requestBrowserVoiceSession(): Promise<BrowserVoiceConversation> {
  const response = await fetch("/api/elevenlabs/signed-url", { method: "POST" });
  const payload = (await response.json().catch(() => null)) as VoiceSessionResponse | null;

  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? "Live voice is restricted in this public demo."
        : payload?.error?.message ?? "Voice session could not be prepared.",
    );
  }

  if (payload?.data?.mode !== "voice" || !payload.data.signedUrl) {
    throw new Error(
      payload?.error?.message ??
        "Voice provider is not configured.",
    );
  }

  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is unavailable.");
  }

  const microphoneProbe = await navigator.mediaDevices.getUserMedia({ audio: true });

  try {
    const { Conversation } = await import("@elevenlabs/react");
    let activeConversation: BrowserVoiceConversation | null = null;

    return await Conversation.startSession({
      signedUrl: payload.data.signedUrl,
      connectionType: "websocket",
      onConversationCreated: (conversation: BrowserVoiceConversation) => {
        activeConversation = conversation;
      },
      onModeChange: ({ mode }: { mode: BrowserVoiceMode }) => {
        activeConversation?.setMicMuted?.(mode === "speaking");
      },
      overrides: {
        agent: {
          firstMessage: JANE_OPENER,
        },
      },
    });
  } finally {
    stopMicrophoneProbe(microphoneProbe);
  }
}

export function InterceptorSimulator({ demoMode = false }: InterceptorSimulatorProps) {
  const [controlsReady, setControlsReady] = useState(false);
  const [state, setState] = useState(() => createInitialSimulatorState());
  const voiceConversationRef = useRef<BrowserVoiceConversation | null>(null);
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    setControlsReady(true);
  }, []);

  const handleAccept = useCallback(async () => {
    setState((current) => markVoiceConnecting(current));

    try {
      voiceConversationRef.current = await requestBrowserVoiceSession();
      setState((current) => markVoiceConnected(current));
    } catch (error) {
      voiceConversationRef.current = null;
      setState((current) => runScriptedFallback(current, voiceFallbackReason(error)));
    }
  }, []);

  const handleEnd = useCallback(() => {
    const activeConversation = voiceConversationRef.current;
    voiceConversationRef.current = null;
    void activeConversation?.endSession?.();
    setState((current) => endCall(current));
  }, []);

  const handleToggleMute = useCallback(() => {
    setState((current) => {
      const nextState = toggleMute(current);
      voiceConversationRef.current?.setMicMuted?.(nextState.muted);

      return nextState;
    });
  }, []);

  return (
    <motion.main
      className="simulator-shell"
      data-testid="interceptor-shell"
      initial={false}
    >
      <motion.div
        animate={{ x: 0 }}
        className="simulator-motion-panel"
        initial={shouldReduceMotion ? false : { x: -18 }}
        transition={{ duration: 0.56, ease: [0.22, 1, 0.36, 1] }}
      >
        <CallSimulator
          controlsReady={controlsReady}
          demoMode={demoMode}
          onAccept={handleAccept}
          onDecline={() => setState((current) => declineCall(current))}
          onEnd={handleEnd}
          onSelectScenario={(scenarioId) => setState((current) => selectScenario(current, scenarioId))}
          onToggleMute={handleToggleMute}
          scenarios={demoScenarios}
          state={state}
        />
      </motion.div>
      <motion.div
        animate={{ y: 0 }}
        className="simulator-motion-panel"
        initial={shouldReduceMotion ? false : { y: 18 }}
        transition={{ delay: 0.08, duration: 0.62, ease: [0.22, 1, 0.36, 1] }}
      >
        <CaregiverDashboard
          demoMode={demoMode}
          onBlockNow={() => setState((current) => runScenarioById(current, "scenario_a_police_mas"))}
          onConnectOrTakeMessage={() => setState((current) => runScenarioById(current, "scenario_b_polyclinic"))}
          onInjectScammerTurn1={() => setState((current) => injectCallerTurn(current, "scenario_a_police_mas", 0))}
          onInjectScammerTurn2={() => setState((current) => injectCallerTurn(current, "scenario_a_police_mas", 1))}
          onPassWithFlag={() => setState((current) => runScenarioById(current, "scenario_c_ambiguous"))}
          onReplay={() => setState((current) => runScenario(current))}
          onReplayFamilyBSignature={() => setState((current) => runScenarioById(current, "scenario_d_family_b_signature"))}
          onReset={() => setState((current) => createInitialSimulatorState(current.selectedFamilyId, current.selectedScenarioId))}
          onStartAmbiguousScenario={() => setState((current) => startScenarioById(current, "scenario_c_ambiguous"))}
          onStartLegitimateScenario={() => setState((current) => startScenarioById(current, "scenario_b_polyclinic"))}
          onStartScamScenario={() => setState((current) => startScenarioById(current, "scenario_a_police_mas"))}
          onTamperLedger={() => setState((current) => tamperLedger(current))}
          state={state}
        />
      </motion.div>
    </motion.main>
  );
}
