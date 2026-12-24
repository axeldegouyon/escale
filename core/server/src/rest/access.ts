import { DomainError, forbidden } from '../domain/errors.ts';
import type {
  ApiKeyPrincipal,
  CustomerPrincipal,
  Principal,
  StaffPrincipal,
} from '../domain/principal.ts';

/** Tells whether one access rule of the contract, such as `staff:admin`, accepts a requester. */
function accepts(rule: string, principal: Principal): boolean {
  if (rule === 'any') return true;
  const [kind, right] = [rule.split(':')[0], rule.slice(rule.indexOf(':') + 1)];
  if (principal.kind !== kind) return false;
  if (principal.kind === 'api_key') return principal.scopes.some((scope) => scope === right);
  return kind === rule || (principal.kind === 'staff' && principal.role === right);
}

/**
 * Applies the access rules of an operation.
 * @throws DomainError when the requester is unknown, or known without the right.
 */
export function assertAccess(rules: readonly string[], principal: Principal | null): void {
  if (rules.includes('public')) return;
  if (!principal) throw new DomainError('unauthenticated', 'Sign in first');
  if (!rules.some((rule) => accepts(rule, principal))) throw forbidden();
}

interface WithPrincipal {
  principal: Principal | null;
}

/** Gives the signed-in requester. @throws DomainError without one. */
export function requester({ principal }: WithPrincipal): Principal {
  if (!principal) throw new DomainError('unauthenticated', 'Sign in first');
  return principal;
}

/** Gives the staff member behind a request. @throws DomainError for anyone else. */
export function staffOf(request: WithPrincipal): StaffPrincipal {
  const principal = requester(request);
  if (principal.kind !== 'staff') throw forbidden();
  return principal;
}

/** Gives the customer behind a request. @throws DomainError for anyone else. */
export function customerOf(request: WithPrincipal): CustomerPrincipal {
  const principal = requester(request);
  if (principal.kind !== 'customer') throw forbidden();
  return principal;
}

/** Gives anyone who may have tickets to read. @throws DomainError for a visitor. */
export function ticketReaderOf(
  request: WithPrincipal,
): CustomerPrincipal | StaffPrincipal | ApiKeyPrincipal {
  const principal = requester(request);
  if (principal.kind === 'visitor') throw forbidden();
  return principal;
}
