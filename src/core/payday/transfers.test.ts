import { buildTransferPlan, type TransferInput } from './transfers';

const t = (actionId: string, amount: number, accountId: string | null, isRemainder = false): TransferInput => ({
  actionId,
  label: actionId,
  amount,
  accountId,
  isRemainder,
});

describe('buildTransferPlan', () => {
  it('sépare garder / virer / reste sur le compte du salaire', () => {
    const plan = buildTransferPlan('A', [t('b', 500, 'B'), t('keep', 600, 'A'), t('rest', 1800, 'C', true)], 0);
    expect(plan.lines.map((l) => [l.kind, l.accountId, l.amount])).toEqual([
      ['keep', 'A', 600],
      ['transfer', 'C', 1800],
      ['transfer', 'B', 500],
    ]);
    expect(plan.lines[1].isRemainder).toBe(true);
    expect(plan.total).toBe(2900);
  });

  it('regroupe plusieurs actions vers le même compte', () => {
    const plan = buildTransferPlan('A', [t('x', 100, 'B'), t('y', 250.5, 'B')], 649.5);
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0].amount).toBe(350.5);
    expect(plan.lines[0].labels).toEqual(['x', 'y']);
    expect(plan.unallocated).toBe(649.5);
    expect(plan.total).toBe(1000);
  });

  it('range les actions sans compte à part et ignore les montants nuls', () => {
    const plan = buildTransferPlan(null, [t('x', 200, null), t('z', 0, 'B')], 300);
    expect(plan.lines).toEqual([
      { kind: 'no_account', accountId: null, amount: 200, labels: ['x'], isRemainder: false },
    ]);
    expect(plan.unallocated).toBe(300);
  });

  it('sans compte de salaire, tout compte renseigné est un virement', () => {
    const plan = buildTransferPlan(null, [t('x', 100, 'A')], 0);
    expect(plan.lines[0].kind).toBe('transfer');
  });
});
