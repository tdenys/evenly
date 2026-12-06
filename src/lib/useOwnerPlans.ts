import { useMemo } from 'react';
import { useStore } from '@/store/useStore';
import { runWaterfall } from '@/core/waterfall/engine';
import { buildOwnerPlan, type ManualTransfer, type OwnerPlan } from '@/core/payday/ownerPlan';
import type { ManualPaydayAmount } from '@/core/payday/types';
import { coupleIncome, incomeShare, orderCouple } from '@/lib/couple';

/** Plan de virements de chaque personne du couple (clé = id de profil), calculé depuis le
 * Waterfall courant — partagé par Répartition, Accueil et le rappel pour ne jamais diverger. */
export function useOwnerPlans(): Record<string, OwnerPlan> {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const envelopes = useStore((s) => s.envelopes);
  const envelopeAccountIds = useStore((s) => s.envelopeAccountIds);
  const paydayActions = useStore((s) => s.paydayActions);

  return useMemo(() => {
    if (!profile || !partner) return {};
    const income = coupleIncome(profile, partner);
    const { envelopeResults } = runWaterfall({ income, envelopes });
    const { personA, personB } = orderCouple(profile, partner);

    const plans: Record<string, OwnerPlan> = {};
    for (const [person, who] of [
      [personA, 'A'],
      [personB, 'B'],
    ] as const) {
      const manualActions: ManualTransfer[] = [];
      for (const action of paydayActions) {
        // Les actions "liées à une enveloppe" sont obsolètes : le récap part des enveloppes.
        if (action.ownerId !== person.id || action.amount.type === 'envelope') continue;
        manualActions.push({
          id: action.id,
          label: action.label,
          priority: action.priority,
          amount: action.amount as ManualPaydayAmount,
          accountId: action.accountId,
        });
      }
      plans[person.id] = buildOwnerPlan({
        who,
        share: incomeShare(person.id, profile, partner, income),
        salary: person.netIncome,
        salaryAccountId: person.salaryAccountId,
        envelopes,
        results: envelopeResults,
        envelopeAccountIds,
        manualActions,
      });
    }
    return plans;
  }, [profile, partner, envelopes, envelopeAccountIds, paydayActions]);
}
