import type { AttributeValue } from './principal.ts';
import type { Language } from './language.ts';

export interface Settings {
  instanceName: string;
  publicBaseUrl: string | null;
  defaultLanguage: Language;
  languages: Language[];
  corsAllowedOrigins: string[];
  ticketNumberPrefix: string;
  attachmentsToAi: boolean;
  attachmentMaxBytes: number;
  ticketRetentionMonths: number;
  conversationAutocloseHours: number;
  ticketWaitingAutosolveDays: number;
  ticketReopenDays: number;
  actionTtlMinutes: number;
  staffTotpRequired: boolean;
  stepUpMinutes: number;
  ticketOverdueHours: number | null;
  llmMonthlyBudgetMicros: number | null;
  captchaProvider: 'none' | 'turnstile' | 'hcaptcha' | 'recaptcha';
  captchaSiteKey: string | null;
  captchaSecretEncrypted: Buffer | null;
}

export interface EmailSettings {
  fromAddress: string | null;
  fromName: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpTls: 'none' | 'starttls' | 'tls';
  smtpUsername: string | null;
  smtpPasswordEncrypted: Buffer | null;
  dnsCheck: EmailDnsCheck | null;
  dnsCheckedAt: Date | null;
}

export interface EmailDnsCheck {
  domain: string;
  records: { kind: 'spf' | 'dkim' | 'dmarc'; ok: boolean; found: string | null; advice: string }[];
}

export type AttributeRule = {
  name: string;
  type: 'string' | 'number' | 'boolean';
  allowed?: AttributeValue[];
  /** `prompt` gives the value to the model and to the rules, `rules` to the rules only. */
  use: 'prompt' | 'rules';
};

export interface HostSettings {
  tokenAlgorithm: 'HS256' | 'EdDSA';
  tokenSecretEncrypted: Buffer | null;
  tokenPublicKey: string | null;
  tokenIssuer: string | null;
  tokenAudience: string | null;
  customerAttributeSchema: AttributeRule[];
}

export interface ThemeColors {
  primary: string;
  onPrimary: string;
  background: string;
  surface: string;
  text: string;
}

export interface ThemeSettings {
  logoStorageKey: string | null;
  colors: { light?: ThemeColors; dark?: ThemeColors };
  font: string | null;
  defaultMode: 'system' | 'light' | 'dark' | 'high_contrast';
}

/** Keeps the declared and valid attributes of a host token; the others are dropped. */
export function acceptAttributes(
  rules: readonly AttributeRule[],
  claims: Record<string, unknown>,
): Record<string, AttributeValue> {
  const accepted: Record<string, AttributeValue> = {};
  for (const rule of rules) {
    const value = claims[rule.name];
    if (typeof value !== rule.type) continue;
    if (typeof value === 'string' && value.length > 100) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (rule.allowed && !rule.allowed.includes(value as AttributeValue)) continue;
    accepted[rule.name] = value as AttributeValue;
  }
  return accepted;
}
