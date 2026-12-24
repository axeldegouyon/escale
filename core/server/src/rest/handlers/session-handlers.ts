import type { SettingsReader } from '../../app/admin/settings-reader.ts';
import type { AuthService } from '../../app/identity/auth-service.ts';
import type { CustomerIdentityService } from '../../app/identity/customer-identity-service.ts';
import type { StaffService } from '../../app/identity/staff-service.ts';
import { supportedLanguage } from '../../domain/language.ts';
import type { StaffUser } from '../../domain/ports/identity.ts';
import { requester, staffOf } from '../access.ts';
import type { HandlersOf, Schemas } from '../types.ts';

interface Dependencies {
  auth: AuthService;
  identity: CustomerIdentityService;
  staff: StaffService;
  settings: SettingsReader;
}

function staffMe(staff: StaffUser, mustEnrollTotp: boolean): Schemas['Me'] {
  const { id, name, email, role, language } = staff;
  const totpEnabled = staff.totpEnabledAt !== null;
  return { kind: 'staff', id, name, email, role, language, totpEnabled, mustEnrollTotp };
}

/** Sign-in, sessions and the account of the signed-in person. */
export function sessionHandlers({
  auth,
  identity,
  staff,
  settings,
}: Dependencies): HandlersOf<
  | 'signInStaff'
  | 'acceptInvitation'
  | 'startCustomerSession'
  | 'startVisitorSession'
  | 'refreshSession'
  | 'revokeSession'
  | 'stepUp'
  | 'getMe'
  | 'changePassword'
  | 'startTotp'
  | 'disableTotp'
  | 'confirmTotp'
> {
  return {
    async signInStaff({ body }) {
      const { email, password, ...second } = body;
      const session = await auth.login(email, password, second);
      const { tokens, mustEnrollTotp } = session;
      return { tokens, mustEnrollTotp, me: staffMe(session.staff, mustEnrollTotp) };
    },
    async acceptInvitation({ body }) {
      const { token, language, ...input } = body;
      const { languages, defaultLanguage, staffTotpRequired } = await settings.current();
      const accepted = await auth.acceptInvitation(token, {
        ...input,
        language: supportedLanguage(language, languages, defaultLanguage),
      });
      const mustEnrollTotp = staffTotpRequired && accepted.staff.totpEnabledAt === null;
      const me = staffMe(accepted.staff, mustEnrollTotp);
      return { tokens: accepted.tokens, mustEnrollTotp, me };
    },
    async startCustomerSession({ body }) {
      const { tokens, customer } = await identity.sessionFromHostToken(body.token);
      const { id, language, name, email } = customer;
      return { tokens, me: { kind: 'customer', id, language, name, email } };
    },
    startVisitorSession: ({ body }) => identity.startVisitor(body.captchaToken, body.language),
    refreshSession: ({ body }) => auth.refresh(body.refreshToken),
    revokeSession: ({ body }) => auth.revoke(body.refreshToken),
    stepUp: (request) => auth.stepUp(staffOf(request), request.body),
    async getMe(request) {
      const principal = requester(request);
      const { kind, id, language } = principal;
      if (principal.kind === 'staff') {
        const [member, mustEnroll] = await Promise.all([
          staff.find(id),
          auth.mustEnrollTotp(principal),
        ]);
        return staffMe(member!, mustEnroll);
      }
      if (principal.kind === 'customer') {
        const { name, email } = principal;
        return { kind, id, language, name, email };
      }
      if (principal.kind === 'api_key') {
        return { kind, id, language, name: principal.name, scopes: [...principal.scopes] };
      }
      return { kind, id, language };
    },
    changePassword: (request) =>
      auth.changePassword(staffOf(request), request.body.current, request.body.next),
    startTotp: (request) => auth.startTotp(staffOf(request)),
    disableTotp: (request) => auth.disableTotp(staffOf(request)),
    async confirmTotp(request) {
      return { recoveryCodes: await auth.confirmTotp(staffOf(request), request.body.code) };
    },
  };
}
