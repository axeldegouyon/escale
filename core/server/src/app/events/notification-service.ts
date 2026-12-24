import { conflict, DomainError, invalid, notFound } from '../../domain/errors.ts';
import type { DomainEvent } from '../../domain/events.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import type { Language } from '../../domain/language.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type {
  EmailKind,
  EmailMessage,
  EmailRepository,
  EmailSender,
  OutgoingEmail,
} from '../../domain/ports/communication.ts';
import type {
  CustomerRepository,
  StaffRepository,
  StaffUser,
} from '../../domain/ports/identity.ts';
import type {
  Clock,
  EventPublisher,
  JobQueue,
  Logger,
  UnitOfWork,
} from '../../domain/ports/platform.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import type { StaffPrincipal } from '../../domain/principal.ts';
import { ticketLabel } from '../../domain/ticket.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import { renderEmail, type EmailContent } from './email-templates.ts';

export interface NotificationOptions {
  /** Replies of a ticket within this time share one email. */
  groupingMinutes: number;
  /** Emails the agents may send to one person. */
  toolEmailsPerHour: number;
  /** Messages one address may leave with the contact form. */
  contactsPerHour: number;
}

type Recipient = { customerId: ID } | { staffId: ID };

interface Dependencies {
  emails: EmailRepository;
  sender: EmailSender;
  settings: Pick<SettingsRepository, 'general' | 'email'>;
  staff: StaffRepository;
  customers: CustomerRepository;
  tickets: TicketRepository;
  events: EventPublisher;
  jobs: JobQueue;
  tx: UnitOfWork;
  clock: Clock;
  logger: Logger;
}

/** Tells people by email that something waits for them, and keeps the log of what was sent. */
export class NotificationService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: NotificationOptions;

  constructor(dependencies: Dependencies, options: NotificationOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  async handle(job: Job): Promise<void> {
    if (job.kind === 'email.send') return this.#send(job);
    if (job.kind === 'email.ticket_reply') {
      return this.#toCustomer('ticket_reply', job.payload['ticketId'] as ID);
    }
    const event = {
      name: job.payload['name'],
      data: job.payload['data'],
    } as Pick<DomainEvent, 'name' | 'data'>;
    await this.#deps.tx.withinTx(() => this.#notify(event));
  }

  list(
    filter: { status?: EmailMessage['status'] | undefined; ticketId?: ID | undefined },
    page: PageRequest,
  ): Promise<Page<EmailMessage>> {
    return this.#deps.emails.list(filter, page);
  }

  /** Keeps the message of a visitor until support has received it. */
  async contactSupport(email: string, message: string, language: Language): Promise<void> {
    const { emails, staff, tx, clock } = this.#deps;
    const address = email.trim().toLowerCase();
    if (!/^[^\s@<>"'(),;:\\]+@[^\s@<>"'(),;:\\]+\.[a-z0-9-]{2,}$/i.test(address)) {
      throw invalid('email', 'The email address is not valid');
    }
    const now = clock.now();
    const since = new Date(now.getTime() - 3_600_000);
    if ((await emails.countContacts(address, since)) >= this.#options.contactsPerHour) {
      throw new DomainError('rate_limited', 'Too many messages: try again later', {
        retryAfter: 3_600,
      });
    }
    await tx.withinTx(async () => {
      const id = newId();
      await emails.insertContact({ id, email: address, language, message, createdAt: now });
      for (const member of (await staff.list()).filter((item) => item.active)) {
        await this.#queue('contact', member, { contactRequestId: id });
      }
    });
  }

  /**
   * Sends at once an email a person has confirmed. Its text is never stored.
   * @throws DomainError when the recipient has no address, gets too many, or the server refuses.
   */
  async sendFromTool(
    to: Recipient,
    subject: string,
    body: string,
    ticketId: ID | null,
  ): Promise<void> {
    const { emails, settings, clock, logger } = this.#deps;
    const now = clock.now();
    const since = new Date(now.getTime() - 3_600_000);
    const limit = this.#options.toolEmailsPerHour;
    if ((await emails.countFromTool(to, since)) >= limit) {
      throw new DomainError(
        'rate_limited',
        `This person already got ${limit} emails in the last hour`,
        { retryAfter: 3_600 },
      );
    }
    const recipient = await this.#recipient(to);
    if (!recipient) throw conflict('This person has no email address');
    const id = newId();
    await emails.insert(this.#row(id, 'tool', to, recipient.language, { ticketId }));
    const { instanceName } = await settings.general();
    let providerMessageId: string;
    try {
      const content = renderEmail('tool', recipient.language, { instanceName, subject, body });
      providerMessageId = await this.#deliver(id, recipient.address, content);
    } catch (error) {
      logger.warn('email not sent', { emailId: id, reason: reasonOf(error) });
      const failedAt = clock.now();
      await emails.update(id, {
        status: 'failed',
        attempts: 1,
        lastError: reasonOf(error),
        failedAt,
      });
      throw new DomainError('unavailable', 'The email could not be sent');
    }
    try {
      await this.#markSent({ id, ticketId, contactRequestId: null }, 1, providerMessageId);
    } catch (error) {
      // The email has left: saying that it failed would only make someone send it again
      logger.error('sent email not recorded', { emailId: id, reason: reasonOf(error) });
    }
  }

  /** Sends a test email to a staff member with the saved settings. */
  async sendTest(principal: StaffPrincipal): Promise<void> {
    const { instanceName } = await this.#deps.settings.general();
    const content = renderEmail('test', principal.language, { instanceName });
    try {
      await this.#deliver(newId(), principal.email, content);
    } catch (error) {
      throw new DomainError('unavailable', `The email could not be sent: ${reasonOf(error)}`);
    }
  }

  /** Decides who is told about an event. */
  async #notify({ name, data }: Pick<DomainEvent, 'name' | 'data'>): Promise<void> {
    const { tickets, staff, jobs, clock } = this.#deps;
    if (name === 'budget.reached') {
      for (const admin of (await staff.list()).filter(
        (item) => item.active && item.role === 'admin',
      )) {
        await this.#queue('budget', admin, {});
      }
      return;
    }
    if (name === 'action.awaiting_approval' && !data.ticketId) {
      return this.#toStaff('staff_approval', null, { pendingActionId: data.actionId ?? null });
    }
    const ticket = data.ticketId ? await tickets.find(data.ticketId) : null;
    if (!ticket || ticket.erasedAt) return;
    const link = { ticketId: ticket.id };
    switch (name) {
      case 'ticket.replied':
        if (data.authorKind === 'customer') return;
        await jobs.enqueue({
          kind: 'email.ticket_reply',
          payload: { ticketId: ticket.id },
          runAt: new Date(clock.now().getTime() + this.#options.groupingMinutes * 60_000),
          dedupeKey: `reply:${ticket.id}`,
        });
        return;
      case 'ticket.autosolved':
        return this.#toCustomer('ticket_autosolved', ticket.id);
      case 'ticket.created':
        // A handover or an approval has its own email: one event, one email
        if (ticket.handoverReason || ticket.pendingApprovals > 0) return;
        return this.#toStaff('staff_new_ticket', ticket.assigneeId, link);
      case 'handover.requested':
        return this.#toStaff('staff_handover', ticket.assigneeId, link);
      case 'action.awaiting_approval':
        return this.#toStaff('staff_approval', ticket.assigneeId, {
          ...link,
          pendingActionId: data.actionId ?? null,
        });
      case 'ticket.overdue':
        return this.#toStaff('staff_overdue', ticket.assigneeId, link, 'admin');
      default:
        return;
    }
  }

  async #toCustomer(kind: EmailKind, ticketId: ID): Promise<void> {
    const { tickets, customers, tx } = this.#deps;
    const ticket = await tickets.find(ticketId);
    if (!ticket?.customerId || ticket.erasedAt) return;
    const customer = await customers.find(ticket.customerId);
    if (!customer?.email) return;
    const row = this.#row(newId(), kind, { customerId: customer.id }, customer.language, {
      ticketId: ticket.mergedIntoId ?? ticketId,
    });
    await tx.withinTx(() => this.#enqueue(row));
  }

  /** Tells the assignee, or everyone who can help when nobody has the ticket. */
  async #toStaff(
    kind: EmailKind,
    assigneeId: ID | null,
    links: Partial<EmailMessage>,
    role?: 'admin',
  ): Promise<void> {
    const people = (await this.#deps.staff.list()).filter((member) => member.active);
    const assignee = people.find((member) => member.id === assigneeId);
    const recipients = assignee ? [assignee] : people.filter((item) => !role || item.role === role);
    for (const member of recipients) await this.#queue(kind, member, links);
  }

  #queue(kind: EmailKind, member: StaffUser, links: Partial<EmailMessage>): Promise<void> {
    return this.#enqueue(this.#row(newId(), kind, { staffId: member.id }, member.language, links));
  }

  async #enqueue(row: EmailMessage): Promise<void> {
    await this.#deps.emails.insert(row);
    await this.#deps.jobs.enqueue({ kind: 'email.send', payload: { emailId: row.id } });
  }

  #row(
    id: ID,
    kind: EmailKind,
    to: Recipient,
    language: Language,
    links: Partial<EmailMessage>,
  ): EmailMessage {
    return {
      id,
      kind,
      status: 'queued',
      recipientCustomerId: 'customerId' in to ? to.customerId : null,
      recipientStaffId: 'staffId' in to ? to.staffId : null,
      recipientAddress: null,
      language,
      ticketId: null,
      pendingActionId: null,
      contactRequestId: null,
      attempts: 0,
      providerMessageId: null,
      lastError: null,
      createdAt: this.#deps.clock.now(),
      sentAt: null,
      failedAt: null,
      ...links,
    };
  }

  /** Writes and sends one email of the log. The job queue retries a failure. */
  async #send(job: Job): Promise<void> {
    const { emails, clock } = this.#deps;
    const email = await emails.find(job.payload['emailId'] as ID);
    if (email?.status !== 'queued') return;
    const to = email.recipientCustomerId
      ? { customerId: email.recipientCustomerId }
      : { staffId: email.recipientStaffId! };
    let providerMessageId: string;
    try {
      const recipient = await this.#recipient(to);
      if (!recipient) throw new Error('The recipient has no email address');
      const content = await this.#content(email);
      providerMessageId = await this.#deliver(
        email.id,
        recipient.address,
        renderEmail(email.kind, email.language, content),
        email.kind === 'contact' ? content.from : undefined,
      );
    } catch (error) {
      const last = job.attempts >= job.maxAttempts;
      await emails.update(email.id, {
        attempts: job.attempts,
        lastError: reasonOf(error),
        ...(last ? { status: 'failed' as const, failedAt: clock.now() } : {}),
      });
      throw error;
    }
    await this.#markSent(email, job.attempts, providerMessageId);
  }

  /** Hands an email to what carries it, from the address of the settings. */
  async #deliver(
    id: ID,
    to: string,
    content: Pick<OutgoingEmail, 'subject' | 'text' | 'html'>,
    replyTo?: string,
  ): Promise<string> {
    const { fromAddress, fromName } = await this.#deps.settings.email();
    if (!fromAddress) throw new Error('No sender address is set');
    return this.#deps.sender.send({
      ...content,
      id,
      from: { name: fromName ?? '', address: fromAddress },
      to,
      ...(replyTo ? { replyTo } : {}),
    });
  }

  /** Records that an email left, tells the host app, and drops the message it carried. */
  async #markSent(
    email: Pick<EmailMessage, 'id' | 'ticketId' | 'contactRequestId'>,
    attempts: number,
    providerMessageId: string,
  ): Promise<void> {
    const { emails, events, tx, clock } = this.#deps;
    const { id: emailId, ticketId, contactRequestId } = email;
    const sentAt = clock.now();
    await tx.withinTx(async () => {
      await emails.update(emailId, { status: 'sent', attempts, providerMessageId, sentAt });
      const data = { emailId, status: 'sent', ...(ticketId ? { ticketId } : {}) };
      await events.publish([{ name: 'email.sent', occurredAt: sentAt, data }]);
      if (contactRequestId) await emails.deleteDeliveredContact(contactRequestId);
    });
  }

  async #content(email: EmailMessage): Promise<EmailContent> {
    const { settings, tickets, emails } = this.#deps;
    const { instanceName, publicBaseUrl, ticketNumberPrefix } = await settings.general();
    const forStaff = email.recipientStaffId !== null;
    const page = (path: string): string | undefined =>
      publicBaseUrl ? `${publicBaseUrl}${forStaff ? '/admin/#' : '/#'}${path}` : undefined;
    if (email.contactRequestId) {
      const contact = await emails.findContact(email.contactRequestId);
      if (!contact) throw notFound('Contact message');
      return { instanceName, from: contact.email, body: contact.message };
    }
    if (email.kind === 'budget') return { instanceName, link: page('/settings/llm') };
    const ticket = email.ticketId ? await tickets.find(email.ticketId) : null;
    if (!ticket) {
      return { instanceName, link: email.pendingActionId ? page('/approvals') : undefined };
    }
    return {
      instanceName,
      ticket: {
        label: ticketLabel(ticketNumberPrefix, ticket.number),
        subject: ticket.subject ?? '',
      },
      link: page(`/tickets/${ticket.id}`),
    };
  }

  async #recipient(to: Recipient): Promise<{ address: string; language: Language } | null> {
    if ('customerId' in to) {
      const customer = await this.#deps.customers.find(to.customerId);
      return customer?.email ? { address: customer.email, language: customer.language } : null;
    }
    const member = await this.#deps.staff.find(to.staffId);
    return member?.active ? { address: member.email, language: member.language } : null;
  }
}

/** Shortens an error of the mail server for the log, without the address it may repeat. */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : 'unknown error';
  return message.replaceAll(/[^\s<>"']+@[^\s<>"']+/g, '[address]').slice(0, 300);
}
