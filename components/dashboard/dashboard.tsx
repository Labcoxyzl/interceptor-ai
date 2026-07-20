"use client";

import { motion } from "motion/react";

import { DemoControls } from "@/components/demo-controls/demo-controls";
import {
  DECISION_LABEL,
  PARENT_OUTCOME_COPY,
  getFamily,
} from "@/components/interceptor-simulator/demo-fixtures";
import type { SimulatorState } from "@/components/interceptor-simulator/types";
import { ScrollArea } from "@/components/ui/scroll-area";

interface DashboardProps {
  demoMode: boolean;
  state: SimulatorState;
  onBlockNow: () => void;
  onConnectOrTakeMessage: () => void;
  onInjectScammerTurn1: () => void;
  onInjectScammerTurn2: () => void;
  onPassWithFlag: () => void;
  onReplay: () => void;
  onReplayFamilyBSignature: () => void;
  onReset: () => void;
  onStartAmbiguousScenario: () => void;
  onStartLegitimateScenario: () => void;
  onStartScamScenario: () => void;
  onTamperLedger: () => void;
}

const RISK_SCORE_MAX = 8;

const callStatusCopy = {
  ringing: "Waiting for protected call",
  screening: "Screening in progress",
  connected: "Parent line connected",
  message_taken: "Message captured",
  flagged: "Call passed with a warning",
  blocked: "Blocked and reported",
  ended: "Session ended",
} as const;

function riskPercent(score: number) {
  return Math.min(100, Math.max(0, (score / RISK_SCORE_MAX) * 100));
}

export function CaregiverDashboard({
  demoMode,
  state,
  onBlockNow,
  onConnectOrTakeMessage,
  onInjectScammerTurn1,
  onInjectScammerTurn2,
  onPassWithFlag,
  onReplay,
  onReplayFamilyBSignature,
  onReset,
  onStartAmbiguousScenario,
  onStartLegitimateScenario,
  onStartScamScenario,
  onTamperLedger,
}: DashboardProps) {
  return (
    <section className="console" data-testid="caregiver-dashboard" aria-label="Caregiver dashboard">
      <ConsoleHeader state={state} />
      <Verdict state={state} />
      <Signals state={state} />
      <LiveTranscript state={state} />
      <EvidenceStrip state={state} />
      {demoMode ? (
        <DemoControls
          onBlockNow={onBlockNow}
          onConnectOrTakeMessage={onConnectOrTakeMessage}
          onInjectScammerTurn1={onInjectScammerTurn1}
          onInjectScammerTurn2={onInjectScammerTurn2}
          onPassWithFlag={onPassWithFlag}
          onReplay={onReplay}
          onReplayFamilyBSignature={onReplayFamilyBSignature}
          onReset={onReset}
          onStartAmbiguousScenario={onStartAmbiguousScenario}
          onStartLegitimateScenario={onStartLegitimateScenario}
          onStartScamScenario={onStartScamScenario}
          onTamperLedger={onTamperLedger}
        />
      ) : null}
    </section>
  );
}

function ConsoleHeader({ state }: { state: SimulatorState }) {
  const family = getFamily(state.selectedFamilyId);

  return (
    <header className="console__header" data-testid="family-header">
      <div className="console__brand">
        <span className="console__mark">Interceptor</span>
        <span className="console__tag">Trust layer for protected calls</span>
      </div>
      <div className="console__protected">
        <span>Protecting</span>
        <strong>
          {family.seniorName} <i>·</i> {family.protectedNumber}
        </strong>
      </div>
    </header>
  );
}

function Verdict({ state }: { state: SimulatorState }) {
  const label = state.decision ? DECISION_LABEL[state.decision] : "READY";
  const parentOutcome = state.decision
    ? PARENT_OUTCOME_COPY[state.decision]
    : "Awaiting screening decision.";

  return (
    <div className="verdict" data-risk={state.riskLevel}>
      <div className="verdict__risk" data-testid="risk-dial" aria-label={`Risk ${state.riskLevel}`}>
        <span className="eyebrow">Risk state</span>
        <motion.strong
          key={`${state.riskLevel}-${state.riskScore}`}
          className="verdict__word"
          initial={{ opacity: 0.5, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          {state.riskLevel}
        </motion.strong>
        <div className="verdict__meter" style={{ "--risk-percent": `${riskPercent(state.riskScore)}%` } as React.CSSProperties}>
          <span />
        </div>
        <span className="verdict__score">
          <b>{state.riskScore}</b> / {RISK_SCORE_MAX} signals detected
        </span>
      </div>
      <div className="verdict__decision" data-testid="decision-card" aria-live="polite">
        <span className="eyebrow">Decision</span>
        <motion.div
          key={label}
          className="decision-stamp"
          initial={{ opacity: 0, scale: 0.92, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.34, ease: [0.34, 1.56, 0.64, 1] }}
        >
          [{label}]
        </motion.div>
        <p data-testid="parent-outcome">{parentOutcome}</p>
        <small>{state.decisionRationale}</small>
        <small className="verdict__status">{callStatusCopy[state.callStatus]}</small>
      </div>
    </div>
  );
}

function Signals({ state }: { state: SimulatorState }) {
  const signals = state.signals.length > 0 ? state.signals : ["No scam signals"];

  return (
    <div className="signals" data-testid="signal-chips">
      <span className="eyebrow">Detected signals</span>
      <div className="signals__row">
        {signals.map((signal) => (
          <span className="chip" key={signal}>
            {signal}
          </span>
        ))}
      </div>
    </div>
  );
}

function LiveTranscript({ state }: { state: SimulatorState }) {
  return (
    <div className="transcript" data-testid="live-transcript">
      <span className="eyebrow">Live transcript</span>
      {state.transcript.length > 0 ? (
        <ScrollArea className="transcript__scroll">
          <ol>
            {state.transcript.map((turn, index) => (
              <motion.li
                animate={{ opacity: 1, y: 0 }}
                className={`turn turn--${turn.speaker}`}
                initial={{ opacity: 0, y: 8 }}
                key={turn.id}
                transition={{ delay: Math.min(index * 0.035, 0.18), duration: 0.24, ease: "easeOut" }}
              >
                <div className="turn__meta">
                  <span>{turn.speaker === "caller" ? "Caller" : "Jane"}</span>
                  <span>{turn.time}</span>
                </div>
                <p>{turn.text}</p>
                {turn.signals.length > 0 ? (
                  <div className="turn__signals">
                    {turn.signals.map((signal) => (
                      <span className="chip chip--mini" key={signal}>
                        {signal}
                      </span>
                    ))}
                  </div>
                ) : null}
              </motion.li>
            ))}
          </ol>
        </ScrollArea>
      ) : (
        <p className="empty-copy">Transcript appears after the protected call is accepted.</p>
      )}
    </div>
  );
}

function EvidenceStrip({ state }: { state: SimulatorState }) {
  return (
    <div className="evidence" aria-label="Evidence and audit">
      <div className="evidence__item" data-testid="audit-ledger-card">
        <span className="eyebrow">Audit ledger</span>
        <strong className={state.ledger.valid ? "ok" : "bad"}>
          {state.ledger.valid ? "Ledger valid" : "Ledger invalid"}
        </strong>
        <code>{state.ledger.entryHash}</code>
      </div>
      <div className="evidence__item" data-testid="signature-network-card">
        <span className="eyebrow">Signature network</span>
        <strong>
          {state.signature.status === "matched"
            ? "Script matched prior family hits."
            : state.signature.status === "new"
              ? "New signature extracted"
              : "No signature yet"}
        </strong>
        <code>{state.signature.signatureHash}</code>
      </div>
      <div className="evidence__item" data-testid="report-package-card">
        <span className="eyebrow">Report package</span>
        {state.reportPackage ? (
          <>
            <strong>{state.reportPackage.packageId}</strong>
            <span className="evidence__note">{state.reportPackage.copy}</span>
          </>
        ) : (
          <strong className="muted">No package for this call</strong>
        )}
      </div>
      <div className="evidence__item" data-testid="caregiver-notification-preview">
        <span className="eyebrow">Caregiver notice</span>
        <span className="evidence__note">{state.notificationCopy}</span>
      </div>
    </div>
  );
}
