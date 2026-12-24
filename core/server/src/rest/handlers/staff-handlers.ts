import type { AuthService } from '../../app/identity/auth-service.ts';
import type { StaffService } from '../../app/identity/staff-service.ts';
import { staffOf } from '../access.ts';
import type { HandlersOf } from '../types.ts';
import { apiKeyView, staffView } from '../views.ts';

/** Staff accounts and API keys. */
export function staffHandlers({
  auth,
  staff,
}: {
  auth: AuthService;
  staff: StaffService;
}): HandlersOf<
  | 'listStaff'
  | 'createStaff'
  | 'updateStaff'
  | 'inviteStaff'
  | 'listApiKeys'
  | 'createApiKey'
  | 'revokeApiKey'
> {
  return {
    async listStaff() {
      return { items: (await staff.list()).map(staffView) };
    },
    async createStaff(request) {
      const created = await staff.create(staffOf(request), request.body);
      return { staff: staffView(created.staff), invitation: created.invitation };
    },
    async updateStaff(request) {
      return staffView(await staff.update(staffOf(request), request.path.id, request.body));
    },
    inviteStaff: (request) => staff.createInvitation(staffOf(request), request.path.id),
    async listApiKeys() {
      return { items: (await auth.listKeys()).map(apiKeyView) };
    },
    async createApiKey(request) {
      const { name, scopes, expiresAt } = request.body;
      const { key, secret } = await auth.createKey(staffOf(request), {
        name,
        scopes,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      });
      return { key: apiKeyView(key), secret };
    },
    revokeApiKey: (request) => auth.revokeKey(staffOf(request), request.path.id),
  };
}
