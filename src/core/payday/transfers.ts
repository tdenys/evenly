// Module pur — transforme le résultat d'un payday en plan de virements concret par compte
// bancaire : ce qu'il faut garder sur le compte de versement du salaire, virer ailleurs, et ce
// qui n'est rattaché à aucun compte. Le total des lignes vaut toujours 100% du salaire.
import { round2 } from './engine';

export interface TransferInput {
  actionId: string;
  label: string;
  amount: number;
  accountId: string | null; // compte de destination déjà résolu (action ou enveloppe liée)
  isRemainder: boolean; // action "tout le reste" — formulée ainsi dans le récap
}

export type TransferKind = 'keep' | 'transfer' | 'no_account';

export interface TransferLine {
  kind: TransferKind;
  accountId: string | null; // null seulement pour 'no_account'
  amount: number;
  labels: string[]; // actions regroupées dans cette ligne
  isRemainder: boolean; // la ligne contient une action "tout le reste"
}

export interface TransferPlan {
  lines: TransferLine[]; // 'keep' d'abord, puis 'transfer' par montant décroissant, puis 'no_account'
  unallocated: number; // salaire non réparti par aucune action (reste après la dernière)
  total: number; // somme des lignes + unallocated
}

export function buildTransferPlan(
  salaryAccountId: string | null,
  inputs: TransferInput[],
  remainder: number
): TransferPlan {
  const byAccount = new Map<string | null, TransferLine>();
  for (const input of inputs) {
    if (input.amount <= 0) continue;
    const key = input.accountId;
    const existing = byAccount.get(key);
    if (existing) {
      existing.amount = round2(existing.amount + input.amount);
      existing.labels.push(input.label);
      existing.isRemainder = existing.isRemainder || input.isRemainder;
    } else {
      byAccount.set(key, {
        kind: key === null ? 'no_account' : key === salaryAccountId ? 'keep' : 'transfer',
        accountId: key,
        amount: round2(input.amount),
        labels: [input.label],
        isRemainder: input.isRemainder,
      });
    }
  }

  const order: Record<TransferKind, number> = { keep: 0, transfer: 1, no_account: 2 };
  const lines = [...byAccount.values()].sort(
    (a, b) => order[a.kind] - order[b.kind] || b.amount - a.amount
  );
  const unallocated = round2(Math.max(remainder, 0));
  const total = round2(lines.reduce((sum, l) => sum + l.amount, 0) + unallocated);
  return { lines, unallocated, total };
}
