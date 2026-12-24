import type { Language } from '../../domain/language.ts';
import type { EmailKind, OutgoingEmail } from '../../domain/ports/communication.ts';
import { escapeHtml, limitedMarkdownToHtml } from './limited-markdown.ts';

export interface EmailContent {
  instanceName: string;
  /** Ticket number and subject, when the email is about a ticket. */
  ticket?: { label: string; subject: string } | undefined;
  /** Page the recipient has to open. */
  link?: string | undefined;
  /** Text written by a person or confirmed by one. */
  subject?: string | undefined;
  body?: string | undefined;
  /** Address the visitor left. */
  from?: string | undefined;
}

interface Template {
  subject: (content: EmailContent) => string;
  intro: string;
  button?: string;
}

const about = ({ ticket }: EmailContent): string =>
  ticket ? ` – ${ticket.label}${ticket.subject ? ` ${ticket.subject}` : ''}` : '';

const EN: Record<EmailKind, Template> = {
  ticket_reply: {
    subject: (content) => `New reply to your request${about(content)}`,
    intro: 'There is a new reply to your request.',
    button: 'Read the reply',
  },
  ticket_autosolved: {
    subject: (content) => `Your request is now solved${about(content)}`,
    intro:
      'We have not heard from you, so your request is now marked as solved. You can still reopen it for a few days.',
    button: 'Open my request',
  },
  staff_new_ticket: {
    subject: (content) => `New ticket${about(content)}`,
    intro: 'A new ticket is waiting for an answer.',
    button: 'Open the ticket',
  },
  staff_handover: {
    subject: (content) => `A customer needs a person${about(content)}`,
    intro: 'The agent handed a conversation over to support.',
    button: 'Open the ticket',
  },
  staff_approval: {
    subject: (content) => `An action waits for your approval${about(content)}`,
    intro: 'A customer confirmed an action that needs the approval of a person.',
    button: 'Review the action',
  },
  staff_overdue: {
    subject: (content) => `Overdue ticket${about(content)}`,
    intro: 'This ticket has been waiting for an answer longer than expected.',
    button: 'Open the ticket',
  },
  contact: {
    subject: () => 'Message from a visitor',
    intro: 'A visitor left this message. Reply to this email to answer them.',
  },
  budget: {
    subject: () => 'The AI budget of the month is spent',
    intro:
      'The agents have stopped answering until next month or until the budget is raised in the settings. Tickets still work.',
    button: 'Open the settings',
  },
  tool: { subject: ({ subject }) => subject ?? '', intro: '' },
  test: { subject: () => 'Test email', intro: 'The email settings work.' },
};

const FR: Record<EmailKind, Template> = {
  ticket_reply: {
    subject: (content) => `Nouvelle réponse à votre demande${about(content)}`,
    intro: 'Votre demande a reçu une nouvelle réponse.',
    button: 'Lire la réponse',
  },
  ticket_autosolved: {
    subject: (content) => `Votre demande est résolue${about(content)}`,
    intro:
      'Sans nouvelle de votre part, votre demande est maintenant marquée comme résolue. Vous pouvez encore la rouvrir pendant quelques jours.',
    button: 'Ouvrir ma demande',
  },
  staff_new_ticket: {
    subject: (content) => `Nouveau ticket${about(content)}`,
    intro: 'Un nouveau ticket attend une réponse.',
    button: 'Ouvrir le ticket',
  },
  staff_handover: {
    subject: (content) => `Un client a besoin d’une personne${about(content)}`,
    intro: 'L’agent a transmis une conversation au support.',
    button: 'Ouvrir le ticket',
  },
  staff_approval: {
    subject: (content) => `Une action attend votre accord${about(content)}`,
    intro: 'Un client a confirmé une action qui demande l’accord d’une personne.',
    button: 'Vérifier l’action',
  },
  staff_overdue: {
    subject: (content) => `Ticket en retard${about(content)}`,
    intro: 'Ce ticket attend une réponse depuis plus longtemps que prévu.',
    button: 'Ouvrir le ticket',
  },
  contact: {
    subject: () => 'Message d’un visiteur',
    intro: 'Un visiteur a laissé ce message. Répondez à cet email pour lui répondre.',
  },
  budget: {
    subject: () => 'Le budget IA du mois est atteint',
    intro:
      'Les agents ne répondent plus jusqu’au mois prochain ou jusqu’à une hausse du budget dans les réglages. Les tickets fonctionnent toujours.',
    button: 'Ouvrir les réglages',
  },
  tool: { subject: ({ subject }) => subject ?? '', intro: '' },
  test: { subject: () => 'Email de test', intro: 'Les réglages d’email fonctionnent.' },
};

const FOOTERS: Record<'en' | 'fr', string> = {
  en: 'This address does not receive replies. To answer, open the chat or your request.',
  fr: 'Cette adresse ne reçoit pas de réponse. Pour répondre, ouvrez le chat ou votre demande.',
};

/** Writes an email in French or in English, with its text and HTML versions. */
export function renderEmail(
  kind: EmailKind,
  language: Language,
  content: EmailContent,
): Pick<OutgoingEmail, 'subject' | 'text' | 'html'> {
  const code = language.startsWith('fr') ? 'fr' : 'en';
  const template = (code === 'fr' ? FR : EN)[kind];
  const footer = kind === 'contact' ? '' : FOOTERS[code];
  const subject = template
    .subject(content)
    .replaceAll(/[\r\n]+/g, ' ')
    .slice(0, 200);
  const button = content.link ? template.button : undefined;
  const text = [
    template.intro,
    content.from,
    content.body,
    button && `${button}: ${content.link}`,
    footer && `--\n${content.instanceName}\n${footer}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const html = [
    template.intro && `<p>${escapeHtml(template.intro)}</p>`,
    content.from && `<p>${escapeHtml(content.from)}</p>`,
    content.body && limitedMarkdownToHtml(content.body),
    button &&
      `<p><a href="${escapeHtml(content.link!)}" style="display:inline-block;padding:10px 16px;` +
        `border-radius:6px;background:#1f2937;color:#ffffff;text-decoration:none">` +
        `${escapeHtml(button)}</a></p>`,
    footer &&
      `<p style="color:#6b7280;font-size:13px">${escapeHtml(content.instanceName)}<br>` +
        `${escapeHtml(footer)}</p>`,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    subject,
    text,
    html:
      `<!doctype html><html lang="${code}"><head><meta charset="utf-8"></head>` +
      `<body style="font-family:system-ui,sans-serif;color:#111827;line-height:1.5">${html}</body></html>`,
  };
}
