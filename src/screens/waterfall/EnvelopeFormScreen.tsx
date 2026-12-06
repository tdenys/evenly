import { useEffect, useLayoutEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/RootNavigator';
import { useStore } from '@/store/useStore';
import type { Amount } from '@/core/waterfall/types';
import { findEnvelope, findEnvelopeResult } from '@/core/waterfall/tree';
import { runWaterfall } from '@/core/waterfall/engine';
import AmountEditor from '@/components/AmountEditor';
import { confirmAction, errorMessage, notify } from '@/lib/alert';
import { coupleIncome, coupleLabels } from '@/lib/couple';
import { formatAmountWithPct } from '@/lib/format';
import { colors, ink } from '@/theme/colors';
import { fonts, type } from '@/theme/typography';
import SectionCard from '@/components/ui/SectionCard';
import AppSwitch from '@/components/ui/AppSwitch';
import Stepper from '@/components/ui/Stepper';
import { ChipRow } from '@/components/ui/Chip';
import Chip from '@/components/ui/Chip';
import Button from '@/components/ui/Button';

type Props = NativeStackScreenProps<RootStackParamList, 'EnvelopeForm'>;

export default function EnvelopeFormScreen({ route, navigation }: Props) {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const envelopes = useStore((s) => s.envelopes);
  const createEnvelope = useStore((s) => s.createEnvelope);
  const updateEnvelope = useStore((s) => s.updateEnvelope);
  const deleteEnvelope = useStore((s) => s.deleteEnvelope);
  const accounts = useStore((s) => s.accounts);
  const loadAccounts = useStore((s) => s.loadAccounts);
  const envelopeAccountIds = useStore((s) => s.envelopeAccountIds);

  const personLabels = coupleLabels(profile, partner);

  const { envelopeId, parentId, period } = route.params;
  const existing = envelopeId ? findEnvelope(envelopes, envelopeId) : undefined;
  const isFolder = (existing?.children.length ?? 0) > 0;
  // Priorité par défaut calculée parmi les enveloppes sœurs (enfants du même parent, ou
  // enveloppes racines si parentId est absent) — pas parmi toutes les enveloppes de l'arbre —
  // et en excluant l'enveloppe en cours d'édition elle-même.
  const siblings = parentId ? (findEnvelope(envelopes, parentId)?.children ?? []) : envelopes;
  const siblingsExcludingSelf = siblings.filter((s) => s.id !== existing?.id);
  const nextPriority =
    siblingsExcludingSelf.length > 0 ? Math.max(...siblingsExcludingSelf.map((e) => e.priority)) + 1 : 1;

  // Calcule ce qu'il reste de disponible dans le pool direct (revenu total à la racine, ou
  // montant du parent) une fois retiré ce que prennent déjà les AUTRES enveloppes sœurs — sert
  // à afficher un repère et à alimenter "Combler avec le reste".
  const income = profile && partner ? coupleIncome(profile, partner) : { a: 0, b: 0 };
  const result = runWaterfall({ income, envelopes });
  const parentAmount = parentId
    ? (findEnvelopeResult(result.envelopeResults, parentId)?.amount ?? 0)
    : result.totalIncome;
  const consumedByOthers = siblingsExcludingSelf.reduce(
    (sum, s) => sum + (findEnvelopeResult(result.envelopeResults, s.id)?.amount ?? 0),
    0
  );
  const available = Math.max(parentAmount - consumedByOthers, 0);

  const [label, setLabel] = useState(existing?.label ?? '');
  const [emoji, setEmoji] = useState(existing?.emoji ?? '💰');
  const [priority, setPriority] = useState(existing?.priority ?? nextPriority);
  const [allocation, setAllocation] = useState<Amount>(
    existing?.allocation ?? { type: 'percent_envelope', pct: 0 }
  );
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [fundedBy, setFundedBy] = useState<'A' | 'B' | 'both' | null>(existing?.fundedBy ?? null);
  const [accountId, setAccountId] = useState<string | null>(
    existing ? (envelopeAccountIds[existing.id] ?? null) : null
  );
  const [goalEnabled, setGoalEnabled] = useState(existing?.goal !== null && existing?.goal !== undefined);
  const [goalTarget, setGoalTarget] = useState(existing?.goal ? String(existing.goal.target) : '');
  const [goalCurrent, setGoalCurrent] = useState(existing?.goal ? String(existing.goal.current) : '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadAccounts().catch((err) => notify('Erreur', errorMessage(err)));
  }, [loadAccounts]);

  const handleSave = async () => {
    if (!label.trim()) {
      notify('Libellé manquant', 'Donne un nom à cette enveloppe.');
      return;
    }
    const targetValue = Number(goalTarget.replace(',', '.'));
    if (goalEnabled && (Number.isNaN(targetValue) || targetValue <= 0)) {
      notify('Objectif invalide', 'Renseigne un montant cible supérieur à 0.');
      return;
    }

    setSaving(true);
    try {
      const currentValue = Number(goalCurrent.replace(',', '.'));
      const input = {
        label: label.trim(),
        emoji: emoji.trim() || '💰',
        priority,
        allocation,
        enabled,
        fundedBy,
        accountId,
        goal: goalEnabled ? { target: targetValue, current: Number.isNaN(currentValue) ? 0 : currentValue } : null,
        period,
      };
      if (existing) {
        await updateEnvelope(existing.id, input);
      } else {
        await createEnvelope({ ...input, parentId: parentId ?? null });
      }
      navigation.goBack();
    } catch (err) {
      notify('Erreur', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleFillRemainder = () => {
    // "% du reste à 100%" ne consomme réellement TOUT ce qu'il reste que si cette enveloppe est
    // traitée en dernier — on la pousse donc systématiquement à la priorité la plus basse.
    setAllocation({ type: 'percent_remaining', pct: 100 });
    setPriority(nextPriority);
  };

  const handleDelete = () => {
    if (!existing) return;
    confirmAction('Supprimer l\'enveloppe', `Supprimer "${existing.label}" ?`, async () => {
      try {
        await deleteEnvelope(existing.id, period);
        navigation.goBack();
      } catch (err) {
        notify('Erreur', errorMessage(err));
      }
    });
  };

  useLayoutEffect(() => {
    navigation.setOptions({
      title: existing ? 'Modifier l\'enveloppe' : 'Nouvelle enveloppe',
      headerLeft: () => (
        <TouchableOpacity onPress={() => navigation.goBack()} hitSlop={8}>
          <Text style={styles.headerAction}>Annuler</Text>
        </TouchableOpacity>
      ),
      headerRight: () => (
        <TouchableOpacity onPress={() => void handleSave()} disabled={saving} hitSlop={8}>
          <Text style={[styles.headerAction, styles.headerActionPrimary, saving && styles.headerActionDisabled]}>
            {saving ? '...' : 'Enregistrer'}
          </Text>
        </TouchableOpacity>
      ),
    });
  }, [navigation, existing, saving, label, emoji, priority, allocation, enabled, fundedBy, accountId, goalEnabled, goalTarget, goalCurrent]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionCard label="Détails">
        <View style={styles.emojiLabelRow}>
          <TextInput style={styles.emojiInput} value={emoji} onChangeText={setEmoji} maxLength={2} />
          <TextInput
            style={[styles.input, styles.labelInput]}
            placeholder="Ex : Investissement"
            value={label}
            onChangeText={setLabel}
          />
        </View>

        <View style={styles.fieldRow}>
          <Text style={styles.fieldLabel}>Priorité (1 = remplie en premier)</Text>
          <Stepper value={priority} onChange={setPriority} min={1} max={99} />
        </View>

        <View style={styles.fieldRow}>
          <Text style={styles.fieldLabel}>Enveloppe active</Text>
          <AppSwitch value={enabled} onValueChange={setEnabled} />
        </View>
      </SectionCard>

      <SectionCard label="Allocation">
        <Text style={styles.availableHint}>
          Reste disponible ici : {formatAmountWithPct(available, parentAmount)}
        </Text>
        <TouchableOpacity style={styles.fillButton} onPress={handleFillRemainder}>
          <Text style={styles.fillButtonText}>Combler avec le reste</Text>
        </TouchableOpacity>
        <AmountEditor value={allocation} onChange={setAllocation} personLabels={personLabels} />
      </SectionCard>

      {/* Un dossier (enveloppe avec sous-enveloppes) ne fait que plafonner ses enfants : objectif et
          financeur se règlent sur les enveloppes qu'il contient. */}
      {!isFolder && (
      <SectionCard label="Objectif">
        <View style={styles.fieldRow}>
          <Text style={styles.fieldLabel}>Objectif actif</Text>
          <AppSwitch value={goalEnabled} onValueChange={setGoalEnabled} />
        </View>
        {goalEnabled && (
          <>
            <Text style={styles.fieldLabel}>Montant cible</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex : 3000"
              value={goalTarget}
              onChangeText={setGoalTarget}
              keyboardType="decimal-pad"
            />
            <Text style={styles.fieldLabel}>Solde actuel</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex : 2460"
              value={goalCurrent}
              onChangeText={setGoalCurrent}
              keyboardType="decimal-pad"
            />
          </>
        )}
      </SectionCard>
      )}

      {!isFolder && (
      <SectionCard label="Financée par">
        <ChipRow>
          {(
            [
              [null, 'Aucun'],
              ['A', personLabels.A],
              ['B', personLabels.B],
              ['both', 'Les deux'],
            ] as const
          ).map(([value, chipLabel]) => (
            <Chip
              key={chipLabel}
              label={chipLabel}
              selected={fundedBy === value}
              onPress={() => setFundedBy(value)}
            />
          ))}
        </ChipRow>
      </SectionCard>
      )}

      {/* Destination bancaire réelle de cet argent — alimente le récap des virements de l'onglet
          Répartition. Sur un dossier : compte par défaut des enveloppes qu'il contient. */}
      <SectionCard label={isFolder ? 'Compte par défaut des enveloppes' : 'Compte cible'}>
        <ChipRow>
          <Chip label="Aucun" selected={accountId === null} onPress={() => setAccountId(null)} />
          {accounts.map((acc) => (
            <Chip key={acc.id} label={acc.label} selected={accountId === acc.id} onPress={() => setAccountId(acc.id)} />
          ))}
        </ChipRow>
        {accounts.length === 0 && (
          <Text style={styles.accountHint}>Aucun compte configuré — ajoute-en un depuis Paramètres.</Text>
        )}
      </SectionCard>

      {existing && <Button title="Supprimer l'enveloppe" variant="text-danger" onPress={handleDelete} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, gap: 14, paddingBottom: 48 },
  accountHint: { fontFamily: fonts.medium, fontSize: 12, color: ink(0.5) },
  headerAction: { fontFamily: fonts.semiBold, fontSize: 14.5, color: ink(0.55), paddingHorizontal: 4 },
  headerActionPrimary: { color: colors.primary, fontFamily: fonts.bold },
  headerActionDisabled: { opacity: 0.5 },
  emojiLabelRow: { flexDirection: 'row', gap: 10 },
  emojiInput: {
    borderWidth: 1.5,
    borderColor: colors.borderInput,
    borderRadius: 10,
    backgroundColor: colors.surface,
    padding: 12,
    fontSize: 22,
    textAlign: 'center',
    width: 56,
  },
  labelInput: { flex: 1 },
  input: {
    borderWidth: 1.5,
    borderColor: colors.borderInput,
    borderRadius: 10,
    backgroundColor: colors.surface,
    padding: 12,
    fontFamily: fonts.medium,
    fontSize: 15,
    color: colors.ink,
  },
  fieldRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  fieldLabel: { ...type.fieldLabel, color: ink(0.6), flexShrink: 1 },
  availableHint: { fontFamily: fonts.semiBold, fontSize: 12.5, color: colors.warning },
  fillButton: {
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderRadius: 20,
    paddingVertical: 6,
    paddingHorizontal: 14,
    alignSelf: 'flex-start',
  },
  fillButtonText: { fontFamily: fonts.bold, fontSize: 12.5, color: colors.primary },
});
