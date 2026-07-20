import { createHash } from "crypto";
import { z } from "zod";

export const signatureUpsertRequestSchema = z
  .object({
    familyId: z.string().trim().min(1).max(120),
    callId: z.string().trim().min(1).max(120),
    claimedAuthority: z.string().trim().min(1).max(160),
    askType: z.string().trim().min(1).max(220),
    pressurePattern: z.string().trim().min(1).max(220),
  })
  .strict();

export type SignatureParts = z.infer<typeof signatureUpsertRequestSchema>;

export type ScamSignature = {
  signatureHash: string;
  normalizedSignature: string;
  familyId: string;
  callId: string;
  claimedAuthority: string;
  askType: string;
  pressurePattern: string;
};

const signaturesByHash = new Map<string, ScamSignature[]>();

export function normalizeSignatureText(input: string) {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeSignature(parts: {
  claimedAuthority: string;
  askType: string;
  pressurePattern: string;
}) {
  return [
    normalizeSignatureText(parts.claimedAuthority),
    normalizeSignatureText(parts.askType),
    normalizeSignatureText(parts.pressurePattern),
  ].join("::");
}

export function hashSignature(parts: {
  claimedAuthority: string;
  askType: string;
  pressurePattern: string;
}) {
  return createHash("sha256").update(normalizeSignature(parts)).digest("hex");
}

export function upsertScamSignature(parts: SignatureParts) {
  const normalizedSignature = normalizeSignature(parts);
  const signatureHash = hashSignature(parts);
  const existing = signaturesByHash.get(signatureHash) ?? [];
  const priorFamilies = [
    ...new Set(
      existing
        .filter((signature) => signature.familyId !== parts.familyId)
        .map((signature) => signature.familyId),
    ),
  ].sort();
  const alreadyStored = existing.some(
    (signature) =>
      signature.familyId === parts.familyId && signature.callId === parts.callId,
  );
  const signature: ScamSignature = {
    signatureHash,
    normalizedSignature,
    familyId: parts.familyId,
    callId: parts.callId,
    claimedAuthority: parts.claimedAuthority,
    askType: parts.askType,
    pressurePattern: parts.pressurePattern,
  };

  if (!alreadyStored) {
    signaturesByHash.set(signatureHash, [...existing, signature]);
  }

  return {
    ...signature,
    matched: priorFamilies.length > 0,
    priorFamilies,
  };
}

export function findSignatureMatch(parts: {
  claimedAuthority: string;
  askType: string;
  pressurePattern: string;
  familyId?: string;
}) {
  const signatureHash = hashSignature(parts);
  const existing = signaturesByHash.get(signatureHash) ?? [];
  const priorFamilies = [
    ...new Set(
      existing
        .filter((signature) => signature.familyId !== parts.familyId)
        .map((signature) => signature.familyId),
    ),
  ].sort();

  return {
    signatureHash,
    matched: priorFamilies.length > 0,
    priorFamilies,
  };
}

export function resetSignatureStore() {
  signaturesByHash.clear();
}

export function inferSignatureParts(transcript: string) {
  const lower = transcript.toLowerCase();
  const claimedAuthority = /\b(police|inspector|cantonment|mas)\b/i.test(
    transcript,
  )
    ? "police mas"
    : /\b(bank|fraud department)\b/i.test(transcript)
      ? "bank"
      : "unknown authority";
  const askType =
    lower.includes("paynow") || lower.includes("holding account")
      ? "paynow to mas holding account"
      : /\b(otp|password)\b/i.test(transcript)
        ? "credential request"
        : lower.includes("remote access")
          ? "remote access"
          : "unknown ask";
  const pressurePattern =
    /\b(arrest|money laundering|legal action)\b/i.test(transcript)
      ? "immediate arrest threat"
      : /\b(immediately|urgent|now|today)\b/i.test(transcript)
        ? "immediate urgency"
        : "unclear pressure";

  return {
    claimedAuthority,
    askType,
    pressurePattern,
  };
}
