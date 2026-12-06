import type { Envelope, EnvelopeResult } from '@/core/waterfall/types';
import { buildOwnerPlan } from './ownerPlan';

const env = (id: string, over: Partial<Envelope> = {}): Envelope => ({
  id,
  label: id,
  emoji: '•',
  priority: 1,
  allocation: { type: 'fixed', value: 0 },
  enabled: true,
  fundedBy: 'A',
  goal: null,
  children: [],
  ...over,
});
const res = (envelopeId: string, amount: number, children: EnvelopeResult[] = []): EnvelopeResult => ({
  envelopeId,
  amount,
  requestedAmount: amount,
  children,
});

const base = { who: 'A' as const, share: 0.6, salary: 2900, salaryAccountId: 'cA', manualActions: [] };

describe('buildOwnerPlan', () => {
  it('ventile les feuilles par compte et garde le reste sur le compte du salaire', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('loyer'), env('plaisir')],
      results: [res('loyer', 500), res('plaisir', 600)],
      envelopeAccountIds: { loyer: 'cB', plaisir: 'cA' },
    });
    // keep = 600 (plaisir) + 1800 (reste du salaire)
    expect(plan.lines.map((l) => [l.kind, l.accountId, l.amount])).toEqual([
      ['keep', 'cA', 2400],
      ['transfer', 'cB', 500],
    ]);
    expect(plan.total).toBe(2900);
    expect(plan.overflow).toBe(0);
  });

  it("un dossier ne bouge pas d'argent : ses enfants héritent de son compte par défaut", () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('voyage', { children: [env('japon'), env('camping')] })],
      results: [res('voyage', 300, [res('japon', 150), res('camping', 100)])],
      envelopeAccountIds: { voyage: 'cC', camping: 'cB' },
    });
    expect(plan.lines.map((l) => [l.accountId, l.amount])).toEqual([
      ['cA', 2650], // 2900 - 150 - 100 : les 50 € de résidu du dossier ne bougent pas
      ['cC', 150],
      ['cB', 100],
    ]);
  });

  it('applique la part des revenus pour une enveloppe financée par les deux, et ignore celles de l’autre', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('commun', { fundedBy: 'both' }), env('pourB', { fundedBy: 'B' })],
      results: [res('commun', 1000), res('pourB', 400)],
      envelopeAccountIds: { commun: 'cC', pourB: 'cB' },
    });
    expect(plan.lines.find((l) => l.accountId === 'cC')?.amount).toBe(600);
    expect(plan.lines.find((l) => l.accountId === 'cB')).toBeUndefined();
  });

  it('signale les enveloppes sans financeur sans les compter dans le plan', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('orpheline', { fundedBy: null })],
      results: [res('orpheline', 250)],
      envelopeAccountIds: {},
    });
    expect(plan.unfunded).toBe(250);
    expect(plan.lines.map((l) => l.amount)).toEqual([2900]);
  });

  it('marque "tout le reste" pour une enveloppe 100 % du reste', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('commun', { allocation: { type: 'percent_remaining', pct: 100 } })],
      results: [res('commun', 1800)],
      envelopeAccountIds: { commun: 'cC' },
    });
    const line = plan.lines.find((l) => l.accountId === 'cC');
    expect(line?.isRemainder).toBe(true);
    expect(line?.amount).toBe(2900); // tout le salaire : rien d'autre n'est planifié
  });

  it('une enveloppe "reste" partagée prend le vrai reste de chaque salaire, pas le prorata', () => {
    // A gagne 2000, B 1000 ; le loyer (1500) n'est payé que par A. Reste couple = 1500.
    // Au prorata A aurait 1000 et B 500 ; en réalité A a 500 de libre et B 1000.
    const common = {
      envelopes: [
        env('loyer', { fundedBy: 'A' }),
        env('reste', { fundedBy: 'both', allocation: { type: 'percent_remaining', pct: 100 } }),
      ],
      results: [res('loyer', 1500), res('reste', 1500)],
      envelopeAccountIds: { loyer: 'cL', reste: 'cC' },
    };
    const planA = buildOwnerPlan({ ...base, who: 'A', share: 2 / 3, salary: 2000, ...common });
    const planB = buildOwnerPlan({ ...base, who: 'B', share: 1 / 3, salary: 1000, salaryAccountId: 'cB', ...common });
    expect(planA.lines.find((l) => l.accountId === 'cC')?.amount).toBe(500);
    expect(planB.lines.find((l) => l.accountId === 'cC')?.amount).toBe(1000);
    // 100 % des deux salaires est ventilé, rien ne reste sur "garder"
    expect(planA.total).toBe(2000);
    expect(planA.lines.find((l) => l.kind === 'keep')).toBeUndefined();
    expect(planB.lines.find((l) => l.kind === 'keep')).toBeUndefined();
  });

  it('une enveloppe "reste" dans un dossier ne touche pas au salaire', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [env('voyage', { children: [env('autre', { allocation: { type: 'percent_remaining', pct: 100 } })] })],
      results: [res('voyage', 300, [res('autre', 300)])],
      envelopeAccountIds: { autre: 'cB' },
    });
    expect(plan.lines.find((l) => l.accountId === 'cB')?.amount).toBe(300);
  });

  it('sans compte de versement, le reste est non réparti ; un dépassement est signalé', () => {
    const noAccount = buildOwnerPlan({
      ...base,
      salaryAccountId: null,
      envelopes: [env('a')],
      results: [res('a', 1000)],
      envelopeAccountIds: { a: 'cB' },
    });
    expect(noAccount.unallocated).toBe(1900);

    const over = buildOwnerPlan({
      ...base,
      salary: 800,
      envelopes: [env('a')],
      results: [res('a', 1000)],
      envelopeAccountIds: { a: 'cB' },
    });
    expect(over.overflow).toBe(200);
  });

  it('ajoute les actions manuelles avec leur compte', () => {
    const plan = buildOwnerPlan({
      ...base,
      envelopes: [],
      results: [],
      envelopeAccountIds: {},
      manualActions: [{ id: 'm', label: 'Épargne', priority: 1, amount: { type: 'fixed', value: 300 }, accountId: 'cB' }],
    });
    expect(plan.lines.find((l) => l.accountId === 'cB')?.amount).toBe(300);
    expect(plan.total).toBe(2900);
  });
});
