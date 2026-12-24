import type { Audience } from '../../domain/principal.ts';
import type { HandoverRule } from '../../domain/profile.ts';
import type { TicketCategory } from '../../domain/ticket.ts';
import { CUSTOMER_TOOLS } from '../tools/builtin/support-tools.ts';

export interface DefaultProfile {
  name: string;
  systemPrompt: string;
  handoverRules: HandoverRule[];
}

/** Agents of a new installation. An administrator then adapts them to the host app. */
export const DEFAULT_PROFILES: Record<Audience, DefaultProfile> = {
  visitor: {
    name: 'Assistant',
    systemPrompt: `Help visitors with general questions about the product, the prices, the policies and
how things work. Search the help articles before you answer. When they do not cover the question,
say so and offer to leave a message for the team.`,
    handoverRules: [],
  },
  customer: {
    name: 'Assistant',
    systemPrompt: `Help customers solve their problem from start to end. Read their data with the tools
before you answer about an order or an account. Search the help articles for policies and steps.
Propose the action that solves the problem as soon as you have what it needs. If they need a
follow-up, open a request for them. Pass the conversation to a person when they ask for one, when a
policy needs a human decision, or when you cannot go further.`,
    handoverRules: [
      { kind: 'keyword', value: 'lawyer' },
      { kind: 'keyword', value: 'avocat' },
    ],
  },
  admin: {
    name: 'Admin assistant',
    systemPrompt: `Help the staff run their support and their app. Read before you answer, and give
figures with their period. For a change of configuration, prepare the draft, explain in one or two
sentences what it changes, and give its review link.`,
    handoverRules: [],
  },
};

/** Built-in tools of each default agent; the admin one gets every admin tool. */
export const DEFAULT_TOOLS: Record<Exclude<Audience, 'admin'>, readonly string[]> = {
  visitor: ['search_knowledge', 'contact_support', 'mark_resolved'],
  customer: ['search_knowledge', ...CUSTOMER_TOOLS],
};

export const DEFAULT_CATEGORIES: Omit<TicketCategory, 'id' | 'position' | 'active'>[] = [
  {
    key: 'order',
    labels: { en: 'Order', fr: 'Commande' },
    sensitive: false,
    agentHint: 'An order, a delivery, a return or an exchange',
  },
  {
    key: 'billing',
    labels: { en: 'Payment and invoice', fr: 'Paiement et facture' },
    sensitive: false,
    agentHint: 'A payment, an invoice, a refund or a subscription',
  },
  {
    key: 'account',
    labels: { en: 'Account', fr: 'Compte' },
    sensitive: false,
    agentHint: 'Sign-in, profile, preferences',
  },
  {
    key: 'technical',
    labels: { en: 'Technical problem', fr: 'Problème technique' },
    sensitive: false,
    agentHint: 'Something does not work or shows an error',
  },
  {
    key: 'privacy',
    labels: { en: 'Personal data', fr: 'Données personnelles' },
    sensitive: true,
    agentHint: 'Access to personal data, its correction or its deletion',
  },
  {
    key: 'other',
    labels: { en: 'Other', fr: 'Autre' },
    sensitive: false,
    agentHint: 'Anything else',
  },
];
