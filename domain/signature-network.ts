import { canonicalJson } from "./canonical-json";
import { sha256 } from "./ledger";
import { redactSensitiveText } from "./report-package";
import type {
  AskType,
  ClaimedAuthority,
  ScamSignature,
  TranscriptTurn,
} from "./types";

export type ExtractScamSignatureInput = {
  callId: string;
  transcript: TranscriptTurn[];
  now: string;
};

export type SignatureMatch = ScamSignature & {
  matchedAuthority: ClaimedAuthority;
  matchedAskType: AskType;
};

type SignatureParts = {
  claimedAuthority: ClaimedAuthority;
  askType: AskType;
  pressurePattern: string;
};

const callerText = (transcript: TranscriptTurn[]): string =>
  transcript
    .filter((turn) => turn.speaker === "caller")
    .map((turn) => turn.text)
    .join(" ")
    .toLowerCase();

const normalizeAuthority = (text: string): ClaimedAuthority => {
  if (/\b(police|inspector|law enforcement|officer)\b/i.test(text)) {
    return "police";
  }

  if (/\b(bank|dbs|ocbc|uob)\b/i.test(text)) {
    return "bank";
  }

  if (/\b(government|govt|mas|cpf|ministry|court)\b/i.test(text)) {
    return "government";
  }

  if (/\b(telco|singtel|starhub|m1)\b/i.test(text)) {
    return "telco";
  }

  if (/\b(clinic|polyclinic|hospital|pharmacy)\b/i.test(text)) {
    return "clinic";
  }

  return "unknown";
};

const normalizeAskType = (text: string): AskType => {
  if (
    /\b(paynow|bank transfer|transfer money|transfer funds|holding account|banking app|account balance|bank account)\b/i.test(
      text,
    )
  ) {
    return "money_transfer";
  }

  if (/\b(otp|one[-\s]?time password)\b/i.test(text)) {
    return "otp";
  }

  if (/\b(password|login)\b/i.test(text)) {
    return "password";
  }

  if (/\b(remote access|anydesk|teamviewer)\b/i.test(text)) {
    return "remote_access";
  }

  if (/\b(nric|card details|card number|cvv|personal data)\b/i.test(text)) {
    return "personal_data";
  }

  return "unknown";
};

const normalizePressurePattern = (text: string): string => {
  const parts = [
    /\b(immediately|right now|urgent|deadline|today|act now|emergency)\b/i.test(
      text,
    )
      ? "urgency"
      : null,
    /\b(arrest|officers? will|hdb|penalty|deportation|legal action|warrant|jail)\b/i.test(
      text,
    )
      ? "threat"
      : null,
    /\b(do not tell|don't tell|dont tell|keep this secret|confidential)\b/i.test(
      text,
    )
      ? "secrecy"
      : null,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join("+") : "none";
};

const signatureParts = (transcript: TranscriptTurn[]): SignatureParts => {
  const text = callerText(transcript);

  return {
    claimedAuthority: normalizeAuthority(text),
    askType: normalizeAskType(text),
    pressurePattern: normalizePressurePattern(text),
  };
};

const signatureHash = (parts: SignatureParts): string => sha256(canonicalJson(parts));

export const extractScamSignature = (
  input: ExtractScamSignatureInput,
): ScamSignature => {
  const parts = signatureParts(input.transcript);
  const scriptSummaryRedacted = redactSensitiveText(
    input.transcript
      .filter((turn) => turn.speaker === "caller")
      .map((turn) => turn.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim(),
  );

  return {
    signatureHash: signatureHash(parts),
    claimedAuthority: parts.claimedAuthority,
    askType: parts.askType,
    pressurePattern: parts.pressurePattern,
    scriptSummaryRedacted,
    firstSeenCallId: input.callId,
    familyHitCount: 1,
    lastSeenAt: input.now,
  };
};

export const upsertScamSignature = (
  signatures: ScamSignature[],
  signature: ScamSignature,
): ScamSignature[] => {
  const existing = signatures.find(
    (item) => item.signatureHash === signature.signatureHash,
  );

  if (!existing) {
    return [...signatures, signature];
  }

  return signatures.map((item) =>
    item.signatureHash === signature.signatureHash
      ? {
          ...item,
          familyHitCount: item.familyHitCount + 1,
          lastSeenAt: signature.lastSeenAt,
        }
      : item,
  );
};

export const matchScamSignature = (
  transcript: TranscriptTurn[],
  signatures: ScamSignature[],
): SignatureMatch | null => {
  const parts = signatureParts(transcript);
  const hash = signatureHash(parts);
  const match = signatures.find((signature) => signature.signatureHash === hash);

  if (!match) {
    return null;
  }

  return {
    ...match,
    matchedAuthority: parts.claimedAuthority,
    matchedAskType: parts.askType,
  };
};
