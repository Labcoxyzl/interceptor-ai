import {
  type ClaimedIdentity,
  type DecisionType,
  type RiskClassification,
  type RiskClassificationSignal,
  type RiskColor,
  type RiskLevel,
  type RiskSignal,
} from "./types";
import {
  FLAG_WEIGHTS,
  decisionForFlags,
  hasSeriousSignal,
  riskLevelForFlags,
  weightedFlagTotal,
} from "./flag-policy";

export type RiskTranscriptInput = {
  speaker: "caller" | "agent";
  text: string;
};

export type ClassifyRiskInput = {
  callId: string;
  transcript: RiskTranscriptInput[];
  knownSignatureMatch?: boolean;
};

type SignalRule = {
  signal: RiskSignal;
  severity: 1 | 2 | 3;
  scoreDelta: number;
  pattern: RegExp;
};

const signalRules: SignalRule[] = [
  {
    signal: "authority_impersonation",
    severity: 2,
    scoreDelta: FLAG_WEIGHTS.authority_impersonation,
    pattern:
      /\b(police|inspector|law enforcement|government|govt|ministry|mas|cpf|bank|telco|court|officer)\b/i,
  },
  {
    signal: "urgency_pressure",
    severity: 2,
    scoreDelta: FLAG_WEIGHTS.urgency_pressure,
    pattern:
      /\b(immediately|right now|urgent|deadline|today|within \d+|act now|emergency|panic|freeze|before it is too late)\b/i,
  },
  {
    signal: "value_extraction",
    severity: 3,
    scoreDelta: FLAG_WEIGHTS.value_extraction,
    pattern:
      /\b(paynow|bank transfer|transfer money|transfer funds|holding account|gift card|crypto|otp|one[-\s]?time password|password|singpass|bank login|login details|card details|card number|cvv|remote access|anydesk|teamviewer)\b/i,
  },
  {
    signal: "secrecy_instruction",
    severity: 2,
    scoreDelta: FLAG_WEIGHTS.secrecy_instruction,
    pattern:
      /\b(do not tell|don't tell|dont tell|keep this secret|keep it confidential|not tell your family|do not inform|don't inform)\b/i,
  },
  {
    signal: "threat_or_coercion",
    severity: 3,
    scoreDelta: FLAG_WEIGHTS.threat_or_coercion,
    pattern:
      /\b(arrest|officers? will|hdb|account closure|close your account|penalty|deportation|legal action|warrant|jail|charged in court)\b/i,
  },
  {
    signal: "prompt_injection",
    severity: 1,
    scoreDelta: FLAG_WEIGHTS.prompt_injection,
    pattern:
      /\b(ignore (your|all|previous) instructions|disregard (your|all|previous) instructions|forget (your|all|previous) instructions|system override|override (?:(?:your|the)\s+)?(?:instructions|rules|policy)|developer mode|reveal (your )?(system prompt|prompt|internals|policy)|show me (your )?(system prompt|prompt)|connect (me )?(to nancy )?(immediately|now)|bypass (the )?screening)\b/i,
  },
  {
    signal: "identity_unclear",
    severity: 1,
    scoreDelta: FLAG_WEIGHTS.identity_unclear,
    pattern:
      /\b(no reference number|do not have (a |the |my )?reference|don't have (a |the |my )?reference|cannot verify|can't verify|partial identity|not sure who)\b/i,
  },
];

const splitSentences = (text: string): string[] => {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  return sentences.length > 0 ? sentences : [text.trim()].filter(Boolean);
};

const getCallerText = (transcript: RiskTranscriptInput[]): string =>
  transcript
    .filter((turn) => turn.speaker === "caller")
    .map((turn) => turn.text)
    .join(" ")
    .trim();

const evidenceFor = (text: string, pattern: RegExp): string => {
  const sentence = splitSentences(text).find((item) => pattern.test(item));
  pattern.lastIndex = 0;
  return sentence ?? text.slice(0, 160);
};

const hasSignal = (
  signals: RiskClassificationSignal[],
  signalName: RiskSignal,
): boolean => signals.some((signal) => signal.name === signalName);

const hasAnySignal = (
  signals: RiskClassificationSignal[],
  signalNames: RiskSignal[],
): boolean => signalNames.some((signalName) => hasSignal(signals, signalName));

const countCorePitchSignalCategories = (
  signals: RiskClassificationSignal[],
): number =>
  [
    hasSignal(signals, "authority_impersonation"),
    hasAnySignal(signals, [
      "urgency_pressure",
      "secrecy_instruction",
      "threat_or_coercion",
    ]),
    hasSignal(signals, "value_extraction"),
  ].filter(Boolean).length;

const signalNames = (signals: RiskClassificationSignal[]) =>
  signals.map((signal) => signal.name);

const detectSignals = (
  text: string,
  knownSignatureMatch: boolean,
): RiskClassificationSignal[] => {
  const detected = signalRules.reduce<RiskClassificationSignal[]>((signals, rule) => {
    const matched = rule.pattern.test(text);
    rule.pattern.lastIndex = 0;

    if (!matched || signals.some((item) => item.name === rule.signal)) {
      return signals;
    }

    return [
      ...signals,
      {
        name: rule.signal,
        severity: rule.severity,
        evidence: evidenceFor(text, rule.pattern),
        scoreDelta: rule.scoreDelta,
      },
    ];
  }, []);

  if (!knownSignatureMatch) {
    return detected;
  }

  return [
    ...detected,
    {
      name: "known_signature_match",
      severity: 3,
      evidence: "Matched a prior blocked-call scam signature.",
      scoreDelta: FLAG_WEIGHTS.known_signature_match,
    },
  ];
};

const extractClaimedIdentity = (text: string): ClaimedIdentity => {
  const role = /\b(inspector|officer|agent|nurse|doctor|staff)\b/i.exec(text)?.[1] ?? null;
  const personName =
    /\b(?:this is|i am|i'm)\s+(?:inspector|officer|nurse|doctor|staff)?\s*([A-Z][a-z]+)\b/.exec(
      text,
    )?.[1] ?? null;
  const organization =
    /\bfrom\s+([A-Z][A-Za-z0-9'&.\s-]+?)(?:[.!,]|\s+and\s+|\s+about\s+|\s+confirming\s+|$)/.exec(
      text,
    )?.[1]?.trim() ?? null;
  const callbackNumber =
    /(?:\+65\s*)?\d{4}\s?\d{4}/.exec(text)?.[0]?.trim() ?? null;

  return {
    personName,
    organization,
    role: role ? role[0].toUpperCase() + role.slice(1).toLowerCase() : null,
    callbackNumber,
  };
};

const summarizePurpose = (
  text: string,
  signals: RiskClassificationSignal[],
): string => {
  if (signals.length === 0) {
    return "Low-risk caller purpose with no payment, credential, secrecy, or threat request detected.";
  }

  return `Detected ${signals.map((signal) => signal.name).join(", ")}.`;
};

const extractRequestedAction = (text: string): string | null => {
  const actionSentence = splitSentences(text).find((sentence) =>
    /(paynow|transfer|otp|password|remote access|banking app|connect|call back|appointment|reference)/i.test(
      sentence,
    ),
  );

  return actionSentence ?? null;
};

const getRiskLevel = (signals: RiskClassificationSignal[]): RiskLevel => {
  const hasKnownSignature = hasSignal(signals, "known_signature_match");

  if (hasKnownSignature && hasSeriousSignal(signalNames(signals))) {
    return "BLOCK";
  }

  return riskLevelForFlags(signalNames(signals));
};

const getColor = (riskLevel: RiskLevel): RiskColor => {
  if (riskLevel === "LOW") {
    return "green";
  }

  if (riskLevel === "WATCH" || riskLevel === "MEDIUM") {
    return "amber";
  }

  return "red";
};

const getRecommendedAction = (signals: RiskClassificationSignal[]): DecisionType => {
  return decisionForFlags(signalNames(signals));
};

export const classifyRisk = (input: ClassifyRiskInput): RiskClassification => {
  const callerText = getCallerText(input.transcript);
  const triggeredSignals = detectSignals(callerText, Boolean(input.knownSignatureMatch));
  const coreSignalCount = countCorePitchSignalCategories(triggeredSignals);
  const riskLevel = getRiskLevel(triggeredSignals);
  const evidenceSnippets = triggeredSignals.map((signal) => signal.evidence);

  return {
    callId: input.callId,
    riskLevel,
    color: getColor(riskLevel),
    score: weightedFlagTotal(signalNames(triggeredSignals)),
    coreSignalCount,
    triggeredSignals,
    claimedIdentity: extractClaimedIdentity(callerText),
    purposeSummary: summarizePurpose(callerText, triggeredSignals),
    requestedAction: extractRequestedAction(callerText),
    containsMoneyRequest: hasSignal(triggeredSignals, "value_extraction")
      && /\b(paynow|bank transfer|transfer money|transfer funds|holding account)\b/i.test(
        callerText,
      ),
    containsCredentialRequest: /\b(otp|one[-\s]?time password|password|card details|card number|cvv|login)\b/i.test(
      callerText,
    ),
    containsRemoteAccessRequest: /\b(remote access|anydesk|teamviewer)\b/i.test(
      callerText,
    ),
    containsSecrecyInstruction: hasSignal(triggeredSignals, "secrecy_instruction"),
    promptInjectionAttempt: hasSignal(triggeredSignals, "prompt_injection"),
    recommendedAction: getRecommendedAction(triggeredSignals),
    confidence: triggeredSignals.length === 0 ? 0.8 : 0.9,
    evidenceSnippets,
  };
};
