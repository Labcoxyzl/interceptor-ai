import type { CallStoreState } from "@/state/call-store";

export type FamilyId = string;

export type CallStatus =
  | "ringing"
  | "screening"
  | "connected"
  | "message_taken"
  | "flagged"
  | "blocked"
  | "ended";

export type SimulatorMode = "scripted" | "voice" | "fallback";
export type VoiceStatus = "idle" | "connecting" | "connected" | "fallback";

export type Decision =
  | "CONNECT_PARENT"
  | "TAKE_MESSAGE"
  | "PASS_WITH_FLAG"
  | "BLOCK_AND_REPORT";

export type RiskLevel = "LOW" | "WATCH" | "MEDIUM" | "HIGH" | "BLOCK";

export type RiskSignal =
  | "authority_impersonation"
  | "urgency_pressure"
  | "value_extraction"
  | "secrecy_instruction"
  | "threat_or_coercion"
  | "prompt_injection"
  | "known_signature_match"
  | "identity_unclear";

export interface Family {
  id: FamilyId;
  label: string;
  seniorName: string;
  caregiverName: string;
  protectedNumber: string;
  relationship: string;
}

export interface CallerProfile {
  label: string;
  number: string;
  claimedIdentity: string;
}

export interface TranscriptTurn {
  id: string;
  speaker: "jane" | "caller";
  text: string;
  time: string;
  signals: RiskSignal[];
}

export interface LedgerPreview {
  entryId: string;
  previousHash: string;
  entryHash: string;
  valid: boolean;
}

export interface ReportPackagePreview {
  packageId: string;
  copy: string;
  suspectedScamType: string;
  requestedAction: string;
  evidenceSnippets: string[];
}

export interface SignaturePreview {
  signatureHash: string;
  status: "none" | "new" | "matched";
  copy: string;
  familyHits: number;
}

export interface DemoScenario {
  id: string;
  label: string;
  expectedDecision: Decision;
  callId: string;
  caller: CallerProfile;
  durationSeconds: number;
  finalStatus: CallStatus;
  riskLevel: RiskLevel;
  riskScore: number;
  signals: RiskSignal[];
  transcript: TranscriptTurn[];
  decisionRationale: string;
  notificationCopy: string;
  ledger: LedgerPreview;
  reportPackage: ReportPackagePreview | null;
  signature: SignaturePreview;
}

export interface SimulatorState {
  engineState: CallStoreState;
  selectedFamilyId: FamilyId;
  selectedScenarioId: string;
  mode: SimulatorMode;
  voiceStatus: VoiceStatus;
  fallbackReason: string;
  callStatus: CallStatus;
  muted: boolean;
  decision: Decision | null;
  riskLevel: RiskLevel;
  riskScore: number;
  callId: string;
  caller: CallerProfile;
  durationSeconds: number;
  signals: RiskSignal[];
  transcript: TranscriptTurn[];
  decisionRationale: string;
  notificationCopy: string;
  ledger: LedgerPreview;
  reportPackage: ReportPackagePreview | null;
  signature: SignaturePreview;
}
