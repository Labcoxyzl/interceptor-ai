import { Mic, MicOff, Phone, PhoneCall, PhoneOff, Square } from "lucide-react";

import { formatDuration, getFamily } from "@/components/interceptor-simulator/demo-fixtures";
import type {
  DemoScenario,
  SimulatorState,
} from "@/components/interceptor-simulator/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface CallSimulatorProps {
  controlsReady: boolean;
  demoMode: boolean;
  scenarios: DemoScenario[];
  state: SimulatorState;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onSelectScenario: (scenarioId: string) => void;
}

const statusLabel = {
  ringing: "RINGING",
  screening: "SCREENING",
  connected: "CONNECTED",
  message_taken: "MESSAGE TAKEN",
  flagged: "FLAGGED",
  blocked: "BLOCKED",
  ended: "ENDED",
} as const;

const modeLabel = (state: SimulatorState): string => {
  if (state.mode === "voice" && state.voiceStatus === "connecting") {
    return "CONNECTING";
  }

  if (state.mode === "voice" && state.voiceStatus === "connected") {
    return "LIVE";
  }

  return "SECURE LINE";
};

export function CallSimulator({
  controlsReady,
  demoMode,
  scenarios,
  state,
  onAccept,
  onDecline,
  onEnd,
  onToggleMute,
  onSelectScenario,
}: CallSimulatorProps) {
  const family = getFamily(state.selectedFamilyId);
  const isConnectingVoice = state.voiceStatus === "connecting";

  return (
    <section className="call-panel" data-testid="call-simulator" aria-label="Call simulator">
      <div className="call-panel__top">
        <div>
          <p className="eyebrow">Protected call</p>
          <h1>Jane</h1>
        </div>
        <Badge className="mode-pill" data-testid="mode-indicator">
          {modeLabel(state)}
        </Badge>
      </div>

      <div className="protected-line">
        <div>
          <span>Jane answers first</span>
          <strong>{family.protectedNumber}</strong>
        </div>
        <PhoneCall aria-hidden="true" size={22} />
      </div>

      <div className="caller-card">
        <div className="caller-card__ring">
          <Phone aria-hidden="true" size={30} />
        </div>
        <div className="min-w-0">
          <p>{state.caller.label}</p>
          <h2>{state.caller.number}</h2>
          <span>{state.caller.claimedIdentity}</span>
        </div>
      </div>

      <Separator className="call-separator" />

      {demoMode ? (
        <label className="scenario-select" htmlFor="scenario-select">
          <span>Scenario</span>
          <select
            disabled={!controlsReady}
            id="scenario-select"
            onChange={(event) => onSelectScenario(event.target.value)}
            value={state.selectedScenarioId}
          >
            {scenarios.map((scenario) => (
              <option key={scenario.id} value={scenario.id}>
                {scenario.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="call-readout">
        <div>
          <span>Call state</span>
          <strong data-testid="call-state">{statusLabel[state.callStatus]}</strong>
        </div>
        <div>
          <span>Duration</span>
          <strong>{formatDuration(state.durationSeconds)}</strong>
        </div>
      </div>

      <p className="fallback-note">{state.fallbackReason}</p>

      <div className="call-controls" aria-label="Call controls">
        <Button
          aria-label="Accept protected call"
          className="control-button control-button--accept"
          disabled={!controlsReady || isConnectingVoice}
          onClick={onAccept}
          title="Accept protected call"
          type="button"
        >
          <PhoneCall aria-hidden="true" size={20} />
          <span>{isConnectingVoice ? "Connecting" : "Accept"}</span>
        </Button>
        <Button
          aria-label="Decline protected call"
          className="control-button"
          disabled={!controlsReady}
          onClick={onDecline}
          title="Decline protected call"
          type="button"
        >
          <PhoneOff aria-hidden="true" size={20} />
          <span>Decline</span>
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label={state.muted ? "Unmute call audio" : "Mute call audio"}
              aria-pressed={state.muted}
              className="icon-control"
              disabled={!controlsReady}
              onClick={onToggleMute}
              title={state.muted ? "Unmute call audio" : "Mute call audio"}
              type="button"
            >
              {state.muted ? <MicOff aria-hidden="true" size={20} /> : <Mic aria-hidden="true" size={20} />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{state.muted ? "Unmute call audio" : "Mute call audio"}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="End call session"
              className="icon-control icon-control--danger"
              disabled={!controlsReady}
              onClick={onEnd}
              title="End call session"
              type="button"
            >
              <Square aria-hidden="true" size={18} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>End call session</TooltipContent>
        </Tooltip>
      </div>
    </section>
  );
}
