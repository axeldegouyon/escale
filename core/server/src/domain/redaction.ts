const SECRETS: readonly RegExp[] = [
  // Keys and tokens with a known prefix
  /\b(?:sk|pk|rk|esk|ghp|gho|github_pat|xox[abprs]|glpat|npm)[-_][A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
const EMAIL = /[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w-])\+?\d[\d .()-]{7,}\d(?![\w-])/g;

/** Tells whether digits pass the check of a payment card number. */
function isCardNumber(text: string): boolean {
  const digits = text.replaceAll(/\D/g, '');
  let sum = 0;
  for (const [index, character] of [...digits].reverse().entries()) {
    const digit = Number(character) * (index % 2 === 1 ? 2 : 1);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

/** Replaces keys, card numbers and bank accounts, which no agent ever needs. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of SECRETS) result = result.replaceAll(pattern, '[secret removed]');
  return result
    .replaceAll(CARD, (match) => (isCardNumber(match) ? '[card number removed]' : match))
    .replaceAll(IBAN, '[bank account removed]');
}

/** Tells whether a text holds a secret that must not leave Escale. */
export function holdsSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}

/** Replaces the personal details that patterns can find, for texts kept without identity. */
export function removePersonalDetails(text: string): string {
  return redactSecrets(text)
    .replaceAll(EMAIL, '[email]')
    .replaceAll(PHONE, '[number]')
    .replaceAll(/\b[A-Z]{0,4}[-#]?\d{4,}\b/g, '[number]');
}

/** Tells whether a text still matches personal data patterns. */
export function looksPersonal(text: string): boolean {
  return removePersonalDetails(text) !== text;
}
