import type { ID } from './ids.ts';
import type { Language } from './language.ts';

export const ROLES = ['admin', 'support'] as const;
export type Role = (typeof ROLES)[number];

/** Who an agent profile or a tool is made for. */
export const AUDIENCES = ['visitor', 'customer', 'admin'] as const;
export type Audience = (typeof AUDIENCES)[number];

export const API_SCOPES = [
  'knowledge:write',
  'tickets:read',
  'tickets:write',
  'reports:read',
  'privacy:manage',
  'mcp:tools',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export type AttributeValue = string | number | boolean;
export type CustomerAttributes = Record<string, AttributeValue>;

interface BasePrincipal {
  readonly id: ID;
  readonly language: Language;
}

export interface VisitorPrincipal extends BasePrincipal {
  readonly kind: 'visitor';
}

export interface CustomerPrincipal extends BasePrincipal {
  readonly kind: 'customer';
  readonly externalId: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly attributes: CustomerAttributes;
  readonly sessionId?: ID;
}

export interface StaffPrincipal extends BasePrincipal {
  readonly kind: 'staff';
  readonly role: Role;
  readonly email: string;
  readonly name: string;
  /** Time of the last proof of identity, in seconds. */
  readonly authTime: number;
  readonly sessionId?: ID;
}

export interface ApiKeyPrincipal extends BasePrincipal {
  readonly kind: 'api_key';
  readonly name: string;
  readonly scopes: readonly ApiScope[];
}

/** Who asks. It is fixed for a whole agent run. */
export type Principal = VisitorPrincipal | CustomerPrincipal | StaffPrincipal | ApiKeyPrincipal;

/** Gives the audience whose tools and profile a principal uses. */
export function audienceOf(principal: Principal): Audience {
  return principal.kind === 'staff' || principal.kind === 'api_key' ? 'admin' : principal.kind;
}

/** Claims a tool parameter can be bound to, or an output checked against. */
export const CLAIMS = [
  'customer.id',
  'customer.external_id',
  'customer.email',
  'staff.id',
  'conversation.id',
] as const;
export type Claim = (typeof CLAIMS)[number];

/**
 * Reads a claim of the principal.
 * A claim the principal does not have gives `undefined`, and the caller must then refuse the call.
 */
export function claimOf(
  principal: Principal,
  claim: Claim,
  conversationId?: ID,
): string | undefined {
  switch (claim) {
    case 'customer.id':
      return principal.kind === 'customer' ? principal.id : undefined;
    case 'customer.external_id':
      return principal.kind === 'customer' ? principal.externalId : undefined;
    case 'customer.email':
      return principal.kind === 'customer' ? (principal.email ?? undefined) : undefined;
    case 'staff.id':
      return principal.kind === 'staff' ? principal.id : undefined;
    case 'conversation.id':
      return conversationId;
  }
}

/** Text that ties a sealed value to one principal. */
export function principalKey(principal: Principal): string {
  return `${principal.kind}:${principal.id}`;
}
