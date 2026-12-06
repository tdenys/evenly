import type { Envelope, EnvelopeResult } from '@/core/waterfall/types';
import { findEnvelopeResult } from '@/core/waterfall/tree';
import type { ManualPaydayAmount } from './types';
import { round2, runPayday } from './engine';
import { buildTransferPlan, type TransferInput, type TransferPlan } from './transfers';

/** Second pont délibéré entre waterfall et payday (avec fromEnvelope.ts) : construit le plan de
 * virements d'UNE personne directement à partir des montants déjà calculés par Waterfall — le
 * récap de Répartition affiche donc exactement les chiffres de Budget, jamais un recalcul.
 *
 * Exception "reste" : une enveloppe racine "100% du reste" financée par la personne (seule ou à
 * deux) prend TOUT ce qui reste réellement de son salaire une fois le reste planifié — pas sa
 * part au prorata du montant couple. Sans ça, dès que les autres enveloppes ne sont pas
 * réparties exactement au prorata des revenus (ex: un loyer payé par une seule personne),
 * l'écart restait sur le compte du salaire au lieu d'atterrir sur le compte du "reste".
 *
 * Règle : l'argent ne bouge qu'au niveau des feuilles (enveloppes sans enfants) ; un dossier
 * (enveloppe avec enfants) ne fait que plafonner ses enfants et fournit son compte cible comme
 * valeur par défaut aux enfants qui n'en ont pas. */

export interface ManualTransfer {
  id: string;
  label: string;
  priority: number;
  amount: ManualPaydayAmount;
  accountId: string | null;
}

export interface OwnerPlanInput {
  who: 'A' | 'B';
  share: number; // part de la personne dans une enveloppe financée par "les deux"
  salary: number;
  salaryAccountId: string | null;
  envelopes: Envelope[];
  results: EnvelopeResult[];
  envelopeAccountIds: Record<string, string | null>;
  manualActions: ManualTransfer[];
}

export interface OwnerPlan extends TransferPlan {
  unfunded: number; // montant d'enveloppes (feuilles) sans financeur — dans Budget, mais à personne
  overflow: number; // dépassement du salaire (0 si tout rentre)
}

function collectLeafTransfers(
  envelopes: Envelope[],
  results: EnvelopeResult[],
  accountIds: Record<string, string | null>,
  who: 'A' | 'B',
  share: number,
  inheritedAccountId: string | null,
  out: { transfers: TransferInput[]; remainders: TransferInput[]; unfunded: number },
  depth: number
): void {
  for (const envelope of envelopes) {
    const amount = findEnvelopeResult(results, envelope.id)?.amount ?? 0;
    const accountId = accountIds[envelope.id] ?? inheritedAccountId;

    if (envelope.children.length > 0) {
      const childResults = findEnvelopeResult(results, envelope.id)?.children ?? [];
      collectLeafTransfers(envelope.children, childResults, accountIds, who, share, accountId, out, depth + 1);
      continue;
    }
    if (amount <= 0) continue;

    if (envelope.fundedBy === null) {
      out.unfunded = round2(out.unfunded + amount);
      continue;
    }
    const isRemainder = envelope.allocation.type === 'percent_remaining' && envelope.allocation.pct === 100;
    const involvesMe = envelope.fundedBy === who || envelope.fundedBy === 'both';
    // Seulement à la racine : dans un dossier, "100% du reste" ne porte que sur le montant du
    // dossier, pas sur le salaire.
    if (isRemainder && depth === 0) {
      if (involvesMe) {
        out.remainders.push({
          actionId: envelope.id,
          label: `${envelope.emoji} ${envelope.label}`,
          amount: 0, // fixé une fois le reste du plan connu (voir buildOwnerPlan)
          accountId,
          isRemainder: true,
        });
      }
      continue;
    }
    const portion = envelope.fundedBy === who ? 1 : envelope.fundedBy === 'both' ? share : 0;
    out.transfers.push({
      actionId: envelope.id,
      label: `${envelope.emoji} ${envelope.label}`,
      amount: round2(amount * portion),
      accountId,
      isRemainder,
    });
  }
}

export function buildOwnerPlan(input: OwnerPlanInput): OwnerPlan {
  const out = { transfers: [] as TransferInput[], remainders: [] as TransferInput[], unfunded: 0 };
  collectLeafTransfers(input.envelopes, input.results, input.envelopeAccountIds, input.who, input.share, null, out, 0);

  const manual = runPayday(
    input.salary,
    input.manualActions.map((a) => ({ id: a.id, label: a.label, description: '', priority: a.priority, amount: a.amount }))
  );
  for (const action of input.manualActions) {
    out.transfers.push({
      actionId: action.id,
      label: action.label,
      amount: manual.actionResults.find((r) => r.actionId === action.id)?.amount ?? 0,
      accountId: action.accountId,
      isRemainder: action.amount.type === 'remainder',
    });
  }

  // Les enveloppes "reste" absorbent ce qui reste du salaire, dans l'ordre (la 1re prend tout).
  let leftover = round2(input.salary - out.transfers.reduce((sum, t) => sum + t.amount, 0));
  for (const remainder of out.remainders) {
    const amount = Math.max(leftover, 0);
    out.transfers.push({ ...remainder, amount });
    leftover = round2(leftover - amount);
  }

  const planned = round2(out.transfers.reduce((sum, t) => sum + t.amount, 0));
  const rest = round2(input.salary - planned);
  const overflow = rest < 0 ? round2(-rest) : 0;
  const positiveRest = Math.max(rest, 0);

  // Ce qui n'est attribué à rien reste sur le compte de versement ("garder") — sans compte de
  // versement renseigné, on ne sait pas où ça va : remonté tel quel en "non réparti".
  if (input.salaryAccountId !== null && positiveRest > 0) {
    out.transfers.push({
      actionId: '__rest__',
      label: 'Reste du salaire',
      amount: positiveRest,
      accountId: input.salaryAccountId,
      isRemainder: false,
    });
  }
  const plan = buildTransferPlan(input.salaryAccountId, out.transfers, input.salaryAccountId === null ? positiveRest : 0);
  return { ...plan, unfunded: out.unfunded, overflow };
}
