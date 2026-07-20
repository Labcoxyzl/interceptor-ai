const OTP_PATTERN = /\b(?:otp|code|pin)?\s*[:#-]?\s*(\d{4,8})\b/gi;
const NRIC_PATTERN = /\b[STFGM]\d{7}[A-Z]\b/gi;
const CARD_PATTERN = /\b(?:\d[ -]?){13,19}\b/g;
const BANK_ACCOUNT_PATTERN = /\b(?:account|acct)\s*(?:number|no\.?)?\s*[:#-]?\s*\d{7,16}\b/gi;

export function redactSensitiveText(input: string) {
  return input
    .replace(NRIC_PATTERN, "[REDACTED_NRIC]")
    .replace(CARD_PATTERN, "[REDACTED_CARD]")
    .replace(BANK_ACCOUNT_PATTERN, "[REDACTED_BANK_ACCOUNT]")
    .replace(OTP_PATTERN, (match, digits: string) => {
      const prefix = match.slice(0, Math.max(0, match.length - digits.length));

      if (/otp|code|pin/i.test(prefix) || digits.length >= 6) {
        return `${prefix}[REDACTED_OTP]`;
      }

      return match;
    });
}

export function compactSnippet(input: string, maxLength = 180) {
  const redacted = redactSensitiveText(input).replace(/\s+/g, " ").trim();

  if (redacted.length <= maxLength) {
    return redacted;
  }

  return `${redacted.slice(0, maxLength - 1).trim()}...`;
}
