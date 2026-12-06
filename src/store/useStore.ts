import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import type { Amount, Envelope, EnvelopeGoal } from '@/core/waterfall/types';
import { findSiblings } from '@/core/waterfall/tree';
import { runWaterfall } from '@/core/waterfall/engine';
import type { PaydayAction, PaydayAmount, PaydayCheck } from '@/core/payday/types';
import type { Subscription, SubscriptionFrequency } from '@/core/subscriptions/types';
import type { Account } from '@/core/accounts/types';
import type { BudgetSnapshot } from '@/core/history/types';
import { buildEnvelopeSnapshot } from '@/core/history/buildSnapshot';
import { orderCouple, coupleIncome } from '@/lib/couple';
import { currentPeriod } from '@/lib/format';

// accountId, comme ownerId, est une FK vers une autre table (accounts) — bolted-on ici plutôt
// que dans le type pur PaydayAction, qui n'a aucun usage pour ni l'un ni l'autre (voir
// src/core/payday/engine.ts, qui ne lit que id/priority/amount).
export type PaydayActionRow = PaydayAction & { ownerId: string; accountId: string | null };

// envelopeId est une FK vers une autre table (envelopes) — même principe que accountId sur
// PaydayActionRow : bolted-on ici, jamais dans le type pur Subscription (src/core/subscriptions
// n'a aucun usage de savoir à quelle enveloppe un abonnement est lié).
export type SubscriptionRow = Subscription & { envelopeId: string | null };

// ownerId référence profiles — même principe que PaydayActionRow/SubscriptionRow : bolted-on
// ici, jamais dans le type pur Account (src/core/accounts n'a aucun usage de savoir à qui
// appartient un compte).
export type AccountRow = Account & { ownerId: string | null };

export interface Profile {
  id: string;
  displayName: string;
  coupleId: string | null;
  netIncome: number;
  paydayDay: number | null;
  salaryAccountId: string | null;
}

export interface Couple {
  id: string;
  inviteCode: string;
}

export type AppStatus = 'loading' | 'signedOut' | 'needsCouple' | 'waitingForPartner' | 'ready';

interface StoreState {
  status: AppStatus;
  profile: Profile | null;
  partner: Profile | null;
  couple: Couple | null;
  envelopes: Envelope[];
  // Compte cible de chaque enveloppe du mois chargé (FK vers accounts) — hors du type pur Envelope,
  // même principe que PaydayActionRow ; clé = id d'enveloppe.
  envelopeAccountIds: Record<string, string | null>;
  paydayActions: PaydayActionRow[];
  subscriptions: SubscriptionRow[];
  accounts: AccountRow[];
  history: BudgetSnapshot[];
  paydayChecks: PaydayCheck[];
  error: string | null;

  init: () => void;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  createCouple: () => Promise<string>;
  joinCouple: (inviteCode: string) => Promise<void>;
  refresh: () => Promise<void>;
  updateMyDisplayName: (displayName: string) => Promise<void>;
  updatePartnerDisplayName: (displayName: string) => Promise<void>;
  updateMyIncome: (netIncome: number) => Promise<void>;
  updatePartnerIncome: (netIncome: number) => Promise<void>;
  updateMyPaydayDay: (day: number | null) => Promise<void>;
  updatePartnerPaydayDay: (day: number | null) => Promise<void>;
  updateMySalaryAccount: (accountId: string | null) => Promise<void>;
  updatePartnerSalaryAccount: (accountId: string | null) => Promise<void>;
  loadEnvelopes: (period: string) => Promise<void>;
  createEnvelope: (input: {
    label: string;
    emoji: string;
    priority: number;
    allocation: Amount;
    enabled: boolean;
    fundedBy: 'A' | 'B' | 'both' | null;
    goal: EnvelopeGoal | null;
    accountId: string | null;
    parentId: string | null;
    period: string;
  }) => Promise<void>;
  updateEnvelope: (
    id: string,
    input: {
      label: string;
      emoji: string;
      priority: number;
      allocation: Amount;
      enabled: boolean;
      fundedBy: 'A' | 'B' | 'both' | null;
      goal: EnvelopeGoal | null;
      accountId: string | null;
      period: string;
    }
  ) => Promise<void>;
  deleteEnvelope: (id: string, period: string) => Promise<void>;
  reorderEnvelopeTo: (id: string, targetIndex: number, period: string) => Promise<void>;
  setEnvelopeEnabled: (id: string, enabled: boolean, period: string) => Promise<void>;
  updateEnvelopeGoalBalance: (id: string, current: number, period: string) => Promise<void>;
  loadPaydayActions: () => Promise<void>;
  createPaydayAction: (input: {
    ownerId: string;
    label: string;
    description: string;
    priority: number;
    amount: PaydayAmount;
    accountId: string | null;
  }) => Promise<void>;
  updatePaydayAction: (
    id: string,
    input: {
      ownerId: string;
      label: string;
      description: string;
      priority: number;
      amount: PaydayAmount;
      accountId: string | null;
    }
  ) => Promise<void>;
  deletePaydayAction: (id: string) => Promise<void>;
  reorderPaydayActionTo: (id: string, targetIndex: number) => Promise<void>;
  loadSubscriptions: () => Promise<void>;
  createSubscription: (input: {
    title: string;
    cost: number;
    frequency: SubscriptionFrequency;
    category: string;
    assignedTo: 'A' | 'B' | 'both';
    envelopeId: string | null;
  }) => Promise<void>;
  updateSubscription: (
    id: string,
    input: {
      title: string;
      cost: number;
      frequency: SubscriptionFrequency;
      category: string;
      assignedTo: 'A' | 'B' | 'both';
      envelopeId: string | null;
    }
  ) => Promise<void>;
  deleteSubscription: (id: string) => Promise<void>;
  loadAccounts: () => Promise<void>;
  createAccount: (input: { label: string; description: string | null; ownerId: string }) => Promise<void>;
  updateAccount: (
    id: string,
    input: { label: string; description: string | null; ownerId: string }
  ) => Promise<void>;
  deleteAccount: (id: string) => Promise<void>;
  loadHistory: () => Promise<void>;
  closeCurrentMonth: () => Promise<void>;
  deleteSnapshot: (id: string) => Promise<void>;
  loadPaydayChecks: () => Promise<void>;
  togglePaydayCheck: (actionId: string) => Promise<void>;
}

const INVITE_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Periods actuellement en cours de seed automatique (voir loadEnvelopes) — évite qu'un
// chargement concurrent du même mois vide ne déclenche une double-duplication.
const seedingPeriods = new Set<string>();

function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += INVITE_CODE_CHARS[Math.floor(Math.random() * INVITE_CODE_CHARS.length)];
  }
  return code;
}

export const useStore = create<StoreState>((set, get) => ({
  status: 'loading',
  profile: null,
  partner: null,
  couple: null,
  envelopes: [],
  envelopeAccountIds: {},
  paydayActions: [],
  subscriptions: [],
  accounts: [],
  history: [],
  paydayChecks: [],
  error: null,

  init: () => {
    supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        set({
          status: 'signedOut',
          profile: null,
          partner: null,
          couple: null,
          envelopes: [],
          paydayActions: [],
          subscriptions: [],
          accounts: [],
          history: [],
          paydayChecks: [],
        });
        return;
      }
      void loadCoupleData(session.user.id, set, get);
    });
  },

  signUp: async (email, password, displayName) => {
    set({ error: null });
    // display_name is read by the `handle_new_user` DB trigger (see supabase/migration.sql),
    // which creates the `profiles` row atomically with the auth.users insert — this avoids a
    // race with the onAuthStateChange listener querying `profiles` before a client-side insert
    // would have landed.
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName } },
    });
    if (error) throw error;
  },

  signIn: async (email, password) => {
    set({ error: null });
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  },

  signOut: async () => {
    await supabase.auth.signOut();
  },

  createCouple: async () => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    let created = false;
    let inviteCode = '';
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      inviteCode = generateInviteCode();
      const { error } = await supabase.rpc('create_couple', { p_invite_code: inviteCode });
      if (error) {
        if (error.code === '23505') continue; // invite code collision, retry
        throw error;
      }
      created = true;
    }
    if (!created) throw new Error("Impossible de générer un code d'invitation, réessaie.");

    await loadCoupleData(profile.id, set, get);
    return inviteCode;
  },

  joinCouple: async (inviteCode: string) => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    const { error } = await supabase.rpc('join_couple', {
      p_invite_code: inviteCode.trim().toUpperCase(),
    });
    if (error) throw new Error("Code d'invitation invalide.");

    await loadCoupleData(profile.id, set, get);
  },

  refresh: async () => {
    const { profile } = get();
    if (!profile) return;
    await loadCoupleData(profile.id, set, get);
  },

  updateMyDisplayName: async (displayName: string) => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    const { error } = await supabase.from('profiles').update({ display_name: displayName }).eq('id', profile.id);
    if (error) throw error;

    await get().refresh();
  },

  updatePartnerDisplayName: async (displayName: string) => {
    // Même principe que updatePartnerIncome : la policy RLS "update own profile" n'autorise
    // que id = auth.uid(), donc modifier le prénom du/de la partenaire passe par le RPC
    // security definer update_partner_display_name (voir supabase/migration.sql).
    const { error } = await supabase.rpc('update_partner_display_name', { p_display_name: displayName });
    if (error) throw error;

    await get().refresh();
  },

  updateMyIncome: async (netIncome: number) => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    const { error } = await supabase.from('profiles').update({ net_income: netIncome }).eq('id', profile.id);
    if (error) throw error;

    await get().refresh();
  },

  updatePartnerIncome: async (netIncome: number) => {
    // La policy RLS "update own profile" n'autorise que id = auth.uid() — modifier le revenu
    // du/de la partenaire passe donc par le RPC security definer update_partner_income (voir
    // supabase/migration.sql), qui ne touche que sa colonne net_income.
    const { error } = await supabase.rpc('update_partner_income', { p_net_income: netIncome });
    if (error) throw error;

    await get().refresh();
  },

  updateMyPaydayDay: async (day: number | null) => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    const { error } = await supabase.from('profiles').update({ payday_day: day }).eq('id', profile.id);
    if (error) throw error;

    await get().refresh();
  },

  updatePartnerPaydayDay: async (day: number | null) => {
    // Même principe que updatePartnerIncome : passe par le RPC security definer
    // update_partner_payday_day (voir supabase/migration.sql), la policy RLS "update own
    // profile" n'autorisant que id = auth.uid().
    const { error } = await supabase.rpc('update_partner_payday_day', { p_payday_day: day });
    if (error) throw error;

    await get().refresh();
  },

  updateMySalaryAccount: async (accountId: string | null) => {
    const { profile } = get();
    if (!profile) throw new Error('Profil introuvable.');

    const { error } = await supabase.from('profiles').update({ salary_account_id: accountId }).eq('id', profile.id);
    if (error) throw error;

    await get().refresh();
  },

  updatePartnerSalaryAccount: async (accountId: string | null) => {
    // Même principe que updatePartnerPaydayDay : passe par le RPC security definer
    // update_partner_salary_account (voir supabase/migration.sql), la policy RLS "update own
    // profile" n'autorisant que id = auth.uid().
    const { error } = await supabase.rpc('update_partner_salary_account', { p_account_id: accountId });
    if (error) throw error;

    await get().refresh();
  },

  loadEnvelopes: async (period) => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('envelopes')
      .select('id, parent_id, label, emoji, priority, allocation, enabled, funded_by, goal_target, goal_current, account_id')
      .eq('couple_id', couple.id)
      .eq('period', period)
      .order('priority', { ascending: true });
    if (error) throw error;

    let rows = data ?? [];

    // Mois sans aucune enveloppe : hérite automatiquement de la structure du mois antérieur le
    // plus récent, plutôt que de forcer l'utilisateur à tout redéfinir (voir CLAUDE.md). Guard
    // anti-course sur `period` : Répartition/Abonnements/Historique appellent tous
    // loadEnvelopes(currentPeriod()) et peuvent se monter en parallèle au démarrage.
    if (rows.length === 0 && !seedingPeriods.has(period)) {
      seedingPeriods.add(period);
      try {
        await seedEnvelopesFromPreviousPeriod(couple.id, period);
        const seeded = await supabase
          .from('envelopes')
          .select('id, parent_id, label, emoji, priority, allocation, enabled, funded_by, goal_target, goal_current, account_id')
          .eq('couple_id', couple.id)
          .eq('period', period)
          .order('priority', { ascending: true });
        if (seeded.error) throw seeded.error;
        rows = seeded.data ?? [];
      } finally {
        seedingPeriods.delete(period);
      }
    }

    const byParent = new Map<string | null, typeof rows>();
    for (const row of rows) {
      const key = row.parent_id;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(row);
    }
    const build = (parentId: string | null): Envelope[] =>
      (byParent.get(parentId) ?? []).map((row) => ({
        id: row.id,
        label: row.label,
        emoji: row.emoji,
        priority: row.priority,
        allocation: row.allocation as Amount,
        enabled: row.enabled,
        fundedBy: row.funded_by as 'A' | 'B' | 'both' | null,
        goal: row.goal_target !== null ? { target: Number(row.goal_target), current: Number(row.goal_current) } : null,
        children: build(row.id),
      }));

    set({
      envelopes: build(null),
      envelopeAccountIds: Object.fromEntries(rows.map((row) => [row.id, row.account_id as string | null])),
    });

    // Après un changement de mois, les liens Payday/Abonnements pointent encore vers les id de
    // l'ancien mois : on les rebranche sur les enveloppes du mois courant (voir CLAUDE.md).
    if (period === currentPeriod() && rows.length > 0) {
      const relinked = await relinkOrphanedEnvelopeRefs(couple.id, rows);
      if (relinked) await Promise.all([get().loadPaydayActions(), get().loadSubscriptions()]);
    }
  },

  createEnvelope: async (input) => {
    const { couple } = get();
    if (!couple) throw new Error('Aucun couple actif.');

    const { data, error } = await supabase
      .from('envelopes')
      .insert({
        couple_id: couple.id,
        parent_id: input.parentId,
        label: input.label,
        emoji: input.emoji,
        priority: input.priority,
        allocation: input.allocation,
        enabled: input.enabled,
        funded_by: input.fundedBy,
        goal_target: input.goal?.target ?? null,
        goal_current: input.goal?.current ?? null,
        account_id: input.accountId,
        period: input.period,
      })
      .select('id')
      .single();
    if (error) throw error;

    await get().loadEnvelopes(input.period);
    // Une enveloppe créée pour un mois non courant ne doit jamais toucher payday_actions (le
    // Payday Flow reste épinglé sur le vrai mois courant — voir CLAUDE.md).
    if (input.period === currentPeriod()) {
      await syncPaydayActionsForEnvelope(data.id, input.fundedBy, input.label, input.emoji, get);
    }
  },

  updateEnvelope: async (id, input) => {
    const { error } = await supabase
      .from('envelopes')
      .update({
        label: input.label,
        emoji: input.emoji,
        priority: input.priority,
        allocation: input.allocation,
        enabled: input.enabled,
        funded_by: input.fundedBy,
        goal_target: input.goal?.target ?? null,
        goal_current: input.goal?.current ?? null,
        account_id: input.accountId,
      })
      .eq('id', id);
    if (error) throw error;

    await get().loadEnvelopes(input.period);
    if (input.period === currentPeriod()) {
      await syncPaydayActionsForEnvelope(id, input.fundedBy, input.label, input.emoji, get);
    }
  },

  deleteEnvelope: async (id, period) => {
    // Nettoie d'abord les actions payday liées (référence vivante — une action pointant vers
    // une enveloppe supprimée n'a plus de sens), sur un état payday_actions frais (l'utilisateur
    // n'a peut-être jamais ouvert l'onglet Salaire cette session). Inconditionnel (pas de gate
    // sur `period`) : une action payday orpheline pointant vers une enveloppe d'un mois non
    // courant est déjà périmée par construction, la nettoyer avec son enveloppe est correct.
    await get().loadPaydayActions();
    const linked = get().paydayActions.filter(
      (a) => a.amount.type === 'envelope' && a.amount.envelopeId === id
    );
    await Promise.all(linked.map((a) => supabase.from('payday_actions').delete().eq('id', a.id)));

    const { error } = await supabase.from('envelopes').delete().eq('id', id);
    if (error) throw error;

    await get().loadEnvelopes(period);
    if (linked.length > 0) await get().loadPaydayActions();
    // subscriptions.envelope_id est "on delete set null" côté DB (voir supabase/migration.sql) —
    // recharge le cache local pour ne pas garder une référence périmée à l'enveloppe supprimée,
    // même précédent que deleteAccount qui recharge paydayActions après un cascade set null.
    await get().loadSubscriptions();
  },

  setEnvelopeEnabled: async (id, enabled, period) => {
    const { error } = await supabase.from('envelopes').update({ enabled }).eq('id', id);
    if (error) throw error;

    await get().loadEnvelopes(period);
  },

  // N'est appelé que quand l'enveloppe a déjà un objectif (goal !== null côté UI) — ne touche
  // jamais goal_target, donc la contrainte de cohérence DB (les deux nulles ou renseignées
  // ensemble) ne peut pas être violée par ce chemin.
  updateEnvelopeGoalBalance: async (id, current, period) => {
    const { error } = await supabase.from('envelopes').update({ goal_current: current }).eq('id', id);
    if (error) throw error;

    await get().loadEnvelopes(period);
  },

  reorderEnvelopeTo: async (id, targetIndex, period) => {
    const { envelopes } = get();
    const siblings = findSiblings(envelopes, id);
    if (!siblings) return;

    const currentIndex = siblings.findIndex((e) => e.id === id);
    if (currentIndex === -1 || currentIndex === targetIndex) return;

    const reordered = [...siblings];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    // Renumérote toutes les enveloppes sœurs selon leur nouvel ordre (le drag & drop peut
    // déplacer un élément de plusieurs positions d'un coup, contrairement à un simple échange
    // de voisins).
    const results = await Promise.all(
      reordered.map((envelope, index) =>
        supabase.from('envelopes').update({ priority: index + 1 }).eq('id', envelope.id)
      )
    );
    const firstError = results.find((r) => r.error)?.error;
    if (firstError) throw firstError;

    await get().loadEnvelopes(period);
  },

  loadPaydayActions: async () => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('payday_actions')
      .select('id, owner, label, description, priority, amount, account_id')
      .eq('couple_id', couple.id)
      .order('priority', { ascending: true });
    if (error) throw error;

    const paydayActions: PaydayActionRow[] = (data ?? []).map((row) => ({
      id: row.id,
      ownerId: row.owner,
      label: row.label,
      description: row.description,
      priority: row.priority,
      amount: row.amount as PaydayAmount,
      accountId: row.account_id,
    }));

    set({ paydayActions });
  },

  createPaydayAction: async (input) => {
    const { couple } = get();
    if (!couple) throw new Error('Aucun couple actif.');

    const { error } = await supabase.from('payday_actions').insert({
      couple_id: couple.id,
      owner: input.ownerId,
      label: input.label,
      description: input.description,
      priority: input.priority,
      amount: input.amount,
      account_id: input.accountId,
    });
    if (error) throw error;

    await get().loadPaydayActions();
  },

  updatePaydayAction: async (id, input) => {
    const { error } = await supabase
      .from('payday_actions')
      .update({
        owner: input.ownerId,
        label: input.label,
        description: input.description,
        priority: input.priority,
        amount: input.amount,
        account_id: input.accountId,
      })
      .eq('id', id);
    if (error) throw error;

    await get().loadPaydayActions();
  },

  deletePaydayAction: async (id) => {
    const { error } = await supabase.from('payday_actions').delete().eq('id', id);
    if (error) throw error;

    await get().loadPaydayActions();
    // La cascade DB supprime déjà les payday_checks de cette action, mais le cache local
    // paydayChecks doit être resynchronisé pour ne pas garder une ligne fantôme jusqu'au
    // prochain focus.
    await get().loadPaydayChecks();
  },

  reorderPaydayActionTo: async (id, targetIndex) => {
    const { paydayActions } = get();
    const moving = paydayActions.find((a) => a.id === id);
    if (!moving) return;

    const siblings = paydayActions.filter((a) => a.ownerId === moving.ownerId);
    const currentIndex = siblings.findIndex((a) => a.id === id);
    if (currentIndex === -1 || currentIndex === targetIndex) return;

    const reordered = [...siblings];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    const results = await Promise.all(
      reordered.map((action, index) =>
        supabase.from('payday_actions').update({ priority: index + 1 }).eq('id', action.id)
      )
    );
    const firstError = results.find((r) => r.error)?.error;
    if (firstError) throw firstError;

    await get().loadPaydayActions();
  },

  loadSubscriptions: async () => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('subscriptions')
      .select('id, title, cost, frequency, category, assigned_to, envelope_id')
      .eq('couple_id', couple.id)
      .order('title', { ascending: true });
    if (error) throw error;

    const subscriptions: SubscriptionRow[] = (data ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      cost: Number(row.cost),
      frequency: row.frequency as SubscriptionFrequency,
      category: row.category,
      assignedTo: row.assigned_to as 'A' | 'B' | 'both',
      envelopeId: row.envelope_id,
    }));

    set({ subscriptions });
  },

  createSubscription: async (input) => {
    const { couple } = get();
    if (!couple) throw new Error('Aucun couple actif.');

    const { error } = await supabase.from('subscriptions').insert({
      couple_id: couple.id,
      title: input.title,
      cost: input.cost,
      frequency: input.frequency,
      category: input.category,
      assigned_to: input.assignedTo,
      envelope_id: input.envelopeId,
    });
    if (error) throw error;

    await get().loadSubscriptions();
  },

  updateSubscription: async (id, input) => {
    const { error } = await supabase
      .from('subscriptions')
      .update({
        title: input.title,
        cost: input.cost,
        frequency: input.frequency,
        category: input.category,
        assigned_to: input.assignedTo,
        envelope_id: input.envelopeId,
      })
      .eq('id', id);
    if (error) throw error;

    await get().loadSubscriptions();
  },

  deleteSubscription: async (id) => {
    const { error } = await supabase.from('subscriptions').delete().eq('id', id);
    if (error) throw error;

    await get().loadSubscriptions();
  },

  loadAccounts: async () => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('accounts')
      .select('id, label, description, owner_id')
      .eq('couple_id', couple.id)
      .order('label', { ascending: true });
    if (error) throw error;

    const accounts: AccountRow[] = (data ?? []).map((row) => ({
      id: row.id,
      label: row.label,
      description: row.description,
      ownerId: row.owner_id,
    }));

    set({ accounts });
  },

  createAccount: async (input) => {
    const { couple } = get();
    if (!couple) throw new Error('Aucun couple actif.');

    const { error } = await supabase.from('accounts').insert({
      couple_id: couple.id,
      label: input.label,
      description: input.description,
      owner_id: input.ownerId,
    });
    if (error) throw error;

    await get().loadAccounts();
  },

  updateAccount: async (id, input) => {
    const { error } = await supabase
      .from('accounts')
      .update({ label: input.label, description: input.description, owner_id: input.ownerId })
      .eq('id', id);
    if (error) throw error;

    await get().loadAccounts();
  },

  deleteAccount: async (id) => {
    // La colonne payday_actions.account_id est "on delete set null" côté DB — supprimer un
    // compte ne supprime jamais les actions qui pointaient dessus, elles repassent juste à
    // "Aucun" (voir supabase/migration.sql). profiles.salary_account_id a le même comportement
    // (voir aussi updateMySalaryAccount) — refresh() en tient compte.
    const { error } = await supabase.from('accounts').delete().eq('id', id);
    if (error) throw error;

    await get().loadAccounts();
    await get().loadPaydayActions();
    await get().refresh();
  },

  loadHistory: async () => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('budget_snapshots')
      .select('id, period, total_income, income_a, income_b, envelopes')
      .eq('couple_id', couple.id)
      .order('period', { ascending: false });
    if (error) throw error;

    const history: BudgetSnapshot[] = (data ?? []).map((row) => ({
      id: row.id,
      period: row.period,
      totalIncome: Number(row.total_income),
      incomeA: Number(row.income_a),
      incomeB: Number(row.income_b),
      envelopes: row.envelopes as BudgetSnapshot['envelopes'],
    }));

    set({ history });
  },

  // Clôturer un mois est un upsert (pas le split create/update habituel des autres domaines) :
  // l'opération est idempotente par mois — re-clôturer le mois courant remplace simplement le
  // snapshot précédent pour ce `period` plutôt que d'échouer ou de dupliquer une ligne.
  closeCurrentMonth: async () => {
    const { couple, profile, partner, envelopes } = get();
    if (!couple || !profile || !partner) throw new Error('Aucun couple actif.');

    const income = coupleIncome(profile, partner);
    const result = runWaterfall({ income, envelopes });
    const envelopeSnapshot = buildEnvelopeSnapshot(envelopes, result.envelopeResults);
    const period = currentPeriod();

    const { error } = await supabase.from('budget_snapshots').upsert(
      {
        couple_id: couple.id,
        period,
        total_income: result.totalIncome,
        income_a: income.a,
        income_b: income.b,
        envelopes: envelopeSnapshot,
      },
      { onConflict: 'couple_id,period' }
    );
    if (error) throw error;

    await get().loadHistory();
  },

  deleteSnapshot: async (id) => {
    const { error } = await supabase.from('budget_snapshots').delete().eq('id', id);
    if (error) throw error;

    await get().loadHistory();
  },

  // Contrairement aux autres domaines, scope aussi sur `period` (mois courant) et pas tout
  // l'historique du couple — la v1 de la checklist n'affiche/n'interagit qu'avec le mois en
  // cours (voir HistoryScreen pour un futur écran de consultation du passé si le besoin se
  // confirme).
  loadPaydayChecks: async () => {
    const { couple } = get();
    if (!couple) return;

    const { data, error } = await supabase
      .from('payday_checks')
      .select('id, action_id, period')
      .eq('couple_id', couple.id)
      .eq('period', currentPeriod());
    if (error) throw error;

    const paydayChecks: PaydayCheck[] = (data ?? []).map((row) => ({
      id: row.id,
      actionId: row.action_id,
      period: row.period,
    }));

    set({ paydayChecks });
  },

  // Cocher/décocher est modélisé par la présence de la ligne (insert/delete), jamais un update —
  // voir le commentaire de la policy RLS dans supabase/migration.sql.
  togglePaydayCheck: async (actionId) => {
    const { couple, paydayChecks } = get();
    if (!couple) throw new Error('Aucun couple actif.');

    const period = currentPeriod();
    const existing = paydayChecks.find((c) => c.actionId === actionId && c.period === period);

    if (existing) {
      const { error } = await supabase.from('payday_checks').delete().eq('id', existing.id);
      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('payday_checks')
        .insert({ couple_id: couple.id, action_id: actionId, period });
      if (error) throw error;
    }

    await get().loadPaydayChecks();
  },
}));

/** Réconcilie les payday_actions "référence vivante" (amount.type === 'envelope') d'une
 * enveloppe avec son `fundedBy` actuel — crée/supprime des lignes selon les personnes
 * attendues, mais ne touche jamais au montant (toujours recalculé à l'affichage, jamais copié
 * ici). Appelée après chaque save d'enveloppe (create/update) dans useStore.ts. */
// Cherche le mois antérieur le plus récent qui a des enveloppes et recrée toute sa structure
// (récursive, tous niveaux) dans `period` avec de nouveaux id — jamais de partage d'id entre
// mois, chaque mois reste ensuite indépendant et librement modifiable comme n'importe quel autre.
async function seedEnvelopesFromPreviousPeriod(coupleId: string, period: string): Promise<void> {
  const { data: prior, error: priorError } = await supabase
    .from('envelopes')
    .select('period')
    .eq('couple_id', coupleId)
    .lt('period', period)
    .order('period', { ascending: false })
    .limit(1);
  if (priorError) throw priorError;
  const sourcePeriod = prior?.[0]?.period as string | undefined;
  if (!sourcePeriod) return;

  const { data: sourceRows, error: sourceError } = await supabase
    .from('envelopes')
    .select('id, parent_id, label, emoji, priority, allocation, enabled, funded_by, goal_target, goal_current, account_id')
    .eq('couple_id', coupleId)
    .eq('period', sourcePeriod)
    .order('priority', { ascending: true });
  if (sourceError) throw sourceError;

  const rows = sourceRows ?? [];
  const byParent = new Map<string | null, typeof rows>();
  for (const row of rows) {
    const key = row.parent_id;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push(row);
  }

  // Parent avant enfants (l'enfant a besoin du NOUVEL id généré par l'insert du parent) —
  // volontairement séquentiel, contrairement aux Promise.all utilisés ailleurs dans ce fichier.
  const insertLevel = async (sourceParentId: string | null, newParentId: string | null): Promise<void> => {
    for (const row of byParent.get(sourceParentId) ?? []) {
      const { data: inserted, error: insertError } = await supabase
        .from('envelopes')
        .insert({
          couple_id: coupleId,
          parent_id: newParentId,
          label: row.label,
          emoji: row.emoji,
          priority: row.priority,
          allocation: row.allocation,
          enabled: row.enabled,
          funded_by: row.funded_by,
          goal_target: row.goal_target,
          goal_current: row.goal_current,
          account_id: row.account_id,
          period,
        })
        .select('id')
        .single();
      if (insertError) throw insertError;
      await insertLevel(row.id, inserted.id);
    }
  };

  await insertLevel(null, null);
}

// Rebranche les actions Payday (amount.envelopeId) et abonnements (envelope_id) dont l'enveloppe
// cible n'appartient pas au mois courant : retrouve l'ancienne enveloppe par son id, puis la
// correspondante du mois courant (même libellé + emoji, même libellé de parent). Sans
// correspondance, le lien reste inchangé. Retourne true si au moins une ligne a été mise à jour.
async function relinkOrphanedEnvelopeRefs(
  coupleId: string,
  currentRows: { id: string; parent_id: string | null; label: string; emoji: string }[]
): Promise<boolean> {
  const currentIds = new Set(currentRows.map((r) => r.id));
  const parentLabel = (row: { parent_id: string | null }, pool: typeof currentRows) =>
    row.parent_id ? (pool.find((r) => r.id === row.parent_id)?.label ?? null) : null;

  const [actionsRes, subsRes] = await Promise.all([
    supabase.from('payday_actions').select('id, amount').eq('couple_id', coupleId),
    supabase.from('subscriptions').select('id, envelope_id').eq('couple_id', coupleId),
  ]);
  if (actionsRes.error) throw actionsRes.error;
  if (subsRes.error) throw subsRes.error;

  const orphanActions = (actionsRes.data ?? []).filter((a) => {
    const amount = a.amount as PaydayAmount;
    return amount.type === 'envelope' && !currentIds.has(amount.envelopeId);
  });
  const orphanSubs = (subsRes.data ?? []).filter((s) => s.envelope_id && !currentIds.has(s.envelope_id));

  const oldIds = [
    ...new Set([
      ...orphanActions.map((a) => (a.amount as { envelopeId: string }).envelopeId),
      ...orphanSubs.map((s) => s.envelope_id as string),
    ]),
  ];
  if (oldIds.length === 0) return false;

  // Les anciennes lignes + leurs parents (pour comparer le libellé du parent).
  const { data: oldRows, error: oldError } = await supabase
    .from('envelopes')
    .select('id, parent_id, label, emoji')
    .eq('couple_id', coupleId)
    .in('id', oldIds);
  if (oldError) throw oldError;
  const parentIds = [...new Set((oldRows ?? []).map((r) => r.parent_id).filter((p): p is string => !!p))];
  const { data: oldParents, error: parentError } = parentIds.length
    ? await supabase.from('envelopes').select('id, parent_id, label, emoji').in('id', parentIds)
    : { data: [], error: null };
  if (parentError) throw parentError;
  const oldPool = [...(oldRows ?? []), ...(oldParents ?? [])];

  const idMap = new Map<string, string>();
  for (const old of oldRows ?? []) {
    const wantedParent = parentLabel(old, oldPool);
    const match = currentRows.find(
      (c) => c.label === old.label && c.emoji === old.emoji && parentLabel(c, currentRows) === wantedParent
    );
    if (match) idMap.set(old.id, match.id);
  }
  if (idMap.size === 0) return false;

  const updates = [
    ...orphanActions
      .filter((a) => idMap.has((a.amount as { envelopeId: string }).envelopeId))
      .map((a) =>
        supabase
          .from('payday_actions')
          .update({ amount: { type: 'envelope', envelopeId: idMap.get((a.amount as { envelopeId: string }).envelopeId) } })
          .eq('id', a.id)
      ),
    ...orphanSubs
      .filter((s) => idMap.has(s.envelope_id as string))
      .map((s) =>
        supabase.from('subscriptions').update({ envelope_id: idMap.get(s.envelope_id as string) }).eq('id', s.id)
      ),
  ];
  const results = await Promise.all(updates);
  const failed = results.find((r) => r.error);
  if (failed?.error) throw failed.error;
  return updates.length > 0;
}

async function syncPaydayActionsForEnvelope(
  envelopeId: string,
  fundedBy: 'A' | 'B' | 'both' | null,
  label: string,
  emoji: string,
  get: () => StoreState
) {
  const { profile, partner, couple } = get();
  if (!profile || !partner || !couple) return;

  // Repart d'un état payday_actions frais : l'utilisateur n'a peut-être jamais ouvert l'onglet
  // Salaire cette session, un état local vide ferait croire à tort qu'aucune action n'existe.
  await get().loadPaydayActions();
  const { paydayActions } = get();

  const { personA, personB } = orderCouple(profile, partner);
  const expectedOwnerIds =
    fundedBy === 'A'
      ? [personA.id]
      : fundedBy === 'B'
        ? [personB.id]
        : fundedBy === 'both'
          ? [personA.id, personB.id]
          : [];

  const linked = paydayActions.filter(
    (a) => a.amount.type === 'envelope' && a.amount.envelopeId === envelopeId
  );

  const toDelete = linked.filter((a) => !expectedOwnerIds.includes(a.ownerId));
  const existingOwnerIds = new Set(linked.map((a) => a.ownerId));
  const toCreateOwnerIds = expectedOwnerIds.filter((ownerId) => !existingOwnerIds.has(ownerId));

  await Promise.all([
    ...toDelete.map((a) => supabase.from('payday_actions').delete().eq('id', a.id)),
    ...toCreateOwnerIds.map((ownerId) => {
      const ownerActions = paydayActions.filter((a) => a.ownerId === ownerId);
      const nextPriority = ownerActions.length > 0 ? Math.max(...ownerActions.map((a) => a.priority)) + 1 : 1;
      // account_id volontairement omis : une action auto-créée par un lien d'enveloppe démarre
      // sans compte (NULL par défaut), l'utilisateur en choisit un ensuite depuis le formulaire.
      return supabase.from('payday_actions').insert({
        couple_id: couple.id,
        owner: ownerId,
        label: `${emoji} ${label}`,
        priority: nextPriority,
        amount: { type: 'envelope', envelopeId },
      });
    }),
  ]);

  if (toDelete.length > 0 || toCreateOwnerIds.length > 0) {
    await get().loadPaydayActions();
  }
}

async function loadCoupleData(
  userId: string,
  set: (partial: Partial<StoreState>) => void,
  get: () => StoreState
) {
  const { data: profileRow, error: profileError } = await supabase
    .from('profiles')
    .select('id, display_name, couple_id, net_income, payday_day, salary_account_id')
    .eq('id', userId)
    .single();
  if (profileError) {
    set({ error: profileError.message, status: 'signedOut' });
    return;
  }

  const profile: Profile = {
    id: profileRow.id,
    displayName: profileRow.display_name,
    coupleId: profileRow.couple_id,
    netIncome: Number(profileRow.net_income),
    paydayDay: profileRow.payday_day,
    salaryAccountId: profileRow.salary_account_id,
  };

  if (!profile.coupleId) {
    set({ status: 'needsCouple', profile, partner: null, couple: null });
    return;
  }

  const { data: coupleRow, error: coupleError } = await supabase
    .from('couples')
    .select('id, invite_code')
    .eq('id', profile.coupleId)
    .single();
  if (coupleError) {
    set({ error: coupleError.message });
    return;
  }
  const couple: Couple = { id: coupleRow.id, inviteCode: coupleRow.invite_code };

  const { data: partnerRow } = await supabase
    .from('profiles')
    .select('id, display_name, couple_id, net_income, payday_day, salary_account_id')
    .eq('couple_id', couple.id)
    .neq('id', userId)
    .maybeSingle();
  const partner: Profile | null = partnerRow
    ? {
        id: partnerRow.id,
        displayName: partnerRow.display_name,
        coupleId: partnerRow.couple_id,
        netIncome: Number(partnerRow.net_income),
        paydayDay: partnerRow.payday_day,
        salaryAccountId: partnerRow.salary_account_id,
      }
    : null;

  if (!partner) {
    set({ status: 'waitingForPartner', profile, couple, partner: null });
    return;
  }

  set({ status: 'ready', profile, couple, partner, error: null });
}
