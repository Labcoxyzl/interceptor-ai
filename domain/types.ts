export const CALL_STATUSES = [
  "ringing",
  "screening",
  "connected",
  "message_taken",
  "flagged",
  "blocked",
  "ended",
] as const;

export const DECISIONS = [
  "CONNECT_PARENT",
  "TAKE_MESSAGE",
  "PASS_WITH_FLAG",
  "BLOCK_AND_REPORT",
] as const;

export const RISK_LEVELS = ["LOW", "WATCH", "MEDIUM", "HIGH", "BLOCK"] as const;

export const RISK_COLORS = ["green", "amber", "red"] as const;

export const RISK_SIGNALS = [
  "authority_impersonation",
  "urgency_pressure",
  "value_extraction",
  "secrecy_instruction",
  "threat_or_coercion",
  "prompt_injection",
  "known_signature_match",
  "identity_unclear",
] as const;

export const CORE_RISK_SIGNALS = [
  "authority_impersonation",
  "urgency_pressure",
  "value_extraction",
] as const;

export const LEDGER_EVENT_TYPES = [
  "CALL_DECISION",
  "REPORT_CREATED",
  "SIGNATURE_CREATED",
  "SIGNATURE_MATCHED",
] as const;

export const CONTACT_CATEGORIES = [
  "family",
  "medical",
  "pharmacy",
  "neighbor",
  "service",
] as const;

export const CALL_VERSIONS = ["v1_web_sim", "v2_twilio"] as const;

export const REPORT_STATUSES = ["generated_demo_stub"] as const;

export const CLAIMED_AUTHORITIES = [
  "police",
  "bank",
  "government",
  "telco",
  "clinic",
  "unknown",
] as const;

export const ASK_TYPES = [
  "money_transfer",
  "otp",
  "password",
  "remote_access",
  "personal_data",
  "unknown",
] as const;

export type CallStatus = (typeof CALL_STATUSES)[number];
export type DecisionType = (typeof DECISIONS)[number];
export type RiskLevel = (typeof RISK_LEVELS)[number];
export type RiskColor = (typeof RISK_COLORS)[number];
export type RiskSignal = (typeof RISK_SIGNALS)[number];
export type CoreRiskSignal = (typeof CORE_RISK_SIGNALS)[number];
export type LedgerEventType = (typeof LEDGER_EVENT_TYPES)[number];
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];
export type CallVersion = (typeof CALL_VERSIONS)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export type ClaimedAuthority = (typeof CLAIMED_AUTHORITIES)[number];
export type AskType = (typeof ASK_TYPES)[number];

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type Family = {
  id: string;
  displayName: string;
  seniorName: string;
  caregiverName: string;
  parentDestinationLabel?: string;
};

export type Contact = {
  id: string;
  familyId: string;
  name: string;
  phoneE164: string;
  category: ContactCategory;
  verified: boolean;
};

export type Call = {
  id: string;
  version: CallVersion;
  familyId: string;
  scenarioId?: string;
  externalCallId?: string;
  fromNumber: string;
  toNumber: string;
  callerLabel: string;
  status: CallStatus;
  decision?: DecisionType;
  riskScore: number;
  riskLevel: RiskLevel;
  startedAt: string;
  endedAt?: string;
};

export type TranscriptTurn = {
  id: string;
  callId: string;
  seq: number;
  speaker: "caller" | "agent";
  text: string;
  isPartial: boolean;
  createdAt: string;
};

export type RiskEvent = {
  id: string;
  callId: string;
  signal: RiskSignal;
  severity: 1 | 2 | 3;
  evidence: string;
  scoreDelta: number;
  createdAt: string;
};

export type RiskClassificationSignal = {
  name: RiskSignal;
  severity: 1 | 2 | 3;
  evidence: string;
  scoreDelta: number;
};

export type ClaimedIdentity = {
  personName: string | null;
  organization: string | null;
  role: string | null;
  callbackNumber: string | null;
};

export type RiskClassification = {
  callId: string;
  riskLevel: RiskLevel;
  color: RiskColor;
  score: number;
  coreSignalCount: number;
  triggeredSignals: RiskClassificationSignal[];
  claimedIdentity: ClaimedIdentity;
  purposeSummary: string;
  requestedAction: string | null;
  containsMoneyRequest: boolean;
  containsCredentialRequest: boolean;
  containsRemoteAccessRequest: boolean;
  containsSecrecyInstruction: boolean;
  promptInjectionAttempt: boolean;
  recommendedAction: DecisionType;
  confidence: number;
  evidenceSnippets: string[];
};

export type DecisionEvent = {
  id: string;
  callId: string;
  decision: DecisionType;
  label: "CONNECTED" | "MESSAGE TAKEN" | "FLAGGED" | "BLOCKED";
  reason: string;
  agentPhrase: string;
  confidence: number;
  createdAt: string;
};

export type LedgerEntry = {
  id: string;
  familyId: string;
  callId: string;
  timestamp: string;
  eventType: LedgerEventType;
  payload: JsonValue;
  payloadHash: string;
  previousHash: string | null;
  entryHash: string;
};

export type ScamReportPackage = {
  status: ReportStatus;
  dashboardCopy: string;
  callerNumber: string;
  callStartedAt: string;
  callEndedAt: string;
  claimedIdentity: string | null;
  suspectedScamType: string;
  requestedAction: string;
  triggeredSignals: RiskSignal[];
  transcriptSummary: string;
  evidenceSnippets: string[];
  ledgerEntryHash: string;
  signatureHash: string;
};

export type ScamSignature = {
  signatureHash: string;
  claimedAuthority: ClaimedAuthority;
  askType: AskType;
  pressurePattern: string;
  scriptSummaryRedacted: string;
  firstSeenCallId: string;
  familyHitCount: number;
  lastSeenAt: string;
};

export type ScenarioTurn = {
  speaker: "caller" | "agent";
  text: string;
};

export type DemoScenario = {
  id: string;
  title: string;
  familyId: string;
  callerLabel: string;
  callerNumber: string;
  toNumber: string;
  turns: ScenarioTurn[];
  expectedSignals: RiskSignal[];
  expectedDecision: DecisionType;
  expectedStatus: CallStatus;
  safeCallDecision?: Extract<DecisionType, "CONNECT_PARENT" | "TAKE_MESSAGE">;
  preseedSignatureScenarioId?: string;
};
