import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  ArrowRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Landmark,
  Pencil,
  TriangleAlert,
} from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import { useFocusEffect } from '@react-navigation/native';
import type { MainTabParamList, RootStackParamList } from '@/navigation/RootNavigator';
import { useStore } from '@/store/useStore';
import type { ManualPaydayAmount, PaydayAmount } from '@/core/payday/types';
import { describeReminderBody } from '@/core/payday/reminderMessage';
import { currentPeriod, formatAmount } from '@/lib/format';
import { errorMessage, notify } from '@/lib/alert';
import { useOwnerPlans } from '@/lib/useOwnerPlans';
import {
  cancelPaydayReminder,
  getNotificationPermissionGranted,
  requestNotificationPermission,
  schedulePaydayReminder,
  sendTestNotification,
} from '@/lib/notifications';
import { colors, ink } from '@/theme/colors';
import { fonts } from '@/theme/typography';
import SummaryCard from '@/components/ui/SummaryCard';
import Stepper from '@/components/ui/Stepper';
import AppSwitch from '@/components/ui/AppSwitch';
import Button from '@/components/ui/Button';

type Props = CompositeScreenProps<
  BottomTabScreenProps<MainTabParamList, 'Payday'>,
  NativeStackScreenProps<RootStackParamList>
>;

function describeManualAmount(amount: PaydayAmount): string {
  const manual = amount as ManualPaydayAmount;
  switch (manual.type) {
    case 'fixed':
      return `${manual.value} € fixe`;
    case 'percent_salary':
      return `${manual.pct}% du salaire`;
    case 'percent_remaining':
      return `${manual.pct}% du reste`;
    case 'remainder':
      return 'Le reste';
    default:
      return '';
  }
}

export default function PaydayScreen({ navigation }: Props) {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const paydayActions = useStore((s) => s.paydayActions);
  const accounts = useStore((s) => s.accounts);
  const transferChecks = useStore((s) => s.transferChecks);
  const loadEnvelopes = useStore((s) => s.loadEnvelopes);
  const loadPaydayActions = useStore((s) => s.loadPaydayActions);
  const loadAccounts = useStore((s) => s.loadAccounts);
  const loadTransferChecks = useStore((s) => s.loadTransferChecks);
  const toggleTransferCheck = useStore((s) => s.toggleTransferCheck);
  const refresh = useStore((s) => s.refresh);
  const [loading, setLoading] = useState(true);
  const [viewedOwnerId, setViewedOwnerId] = useState<string | null>(null);
  const [manualExpanded, setManualExpanded] = useState(false);
  const [paydayDayText, setPaydayDayText] = useState('');
  const [savingDay, setSavingDay] = useState(false);
  const [dayFieldExpanded, setDayFieldExpanded] = useState(false);
  const updateMyPaydayDay = useStore((s) => s.updateMyPaydayDay);
  const updatePartnerPaydayDay = useStore((s) => s.updatePartnerPaydayDay);
  const plans = useOwnerPlans();

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      Promise.all([loadEnvelopes(currentPeriod()), loadPaydayActions(), loadAccounts(), loadTransferChecks(), refresh()])
        .catch((err) => notify('Erreur', errorMessage(err)))
        .finally(() => setLoading(false));
    }, [loadEnvelopes, loadPaydayActions, loadAccounts, loadTransferChecks, refresh])
  );

  const effectiveOwnerId = viewedOwnerId ?? profile?.id ?? null;
  const viewedPaydayDay = effectiveOwnerId === partner?.id ? (partner?.paydayDay ?? null) : (profile?.paydayDay ?? null);
  const partnerLabel = partner?.displayName ?? 'ton/ta partenaire';

  // Le jour de versement est éditable pour n'importe quelle personne depuis n'importe quel
  // compte (comme le revenu) — resynchronisé au changement d'onglet ou si la valeur diverge.
  useEffect(() => {
    setPaydayDayText(viewedPaydayDay ? String(viewedPaydayDay) : '');
  }, [effectiveOwnerId, viewedPaydayDay]);

  const reminderEnabled = paydayDayText.trim() !== '';
  const dayValue = Number(paydayDayText) || 1;

  const handleToggleReminder = (enabled: boolean) => {
    setPaydayDayText(enabled ? String(dayValue) : '');
  };

  const accountLabelOf = (id: string | null) => accounts.find((a) => a.id === id)?.label ?? null;
  const isChecked = (ownerId: string, accountId: string | null) =>
    accountId !== null && transferChecks.some((c) => c.ownerId === ownerId && c.accountId === accountId);

  // Seules les lignes "virer vers" sont à cocher — "garder sur" ne demande aucune action.
  const transferLinesOf = (ownerId: string) =>
    (plans[ownerId]?.lines ?? []).filter((l) => l.kind === 'transfer' && l.accountId !== null);
  const doneCountOf = (ownerId: string) =>
    transferLinesOf(ownerId).filter((l) => isChecked(ownerId, l.accountId)).length;

  const myId = profile?.id ?? null;
  const partnerId = partner?.id ?? null;
  const myTotal = myId ? transferLinesOf(myId).length : 0;
  const partnerTotal = partnerId ? transferLinesOf(partnerId).length : 0;
  const myDone = myId ? doneCountOf(myId) : 0;
  const partnerDone = partnerId ? doneCountOf(partnerId) : 0;
  const totalAll = myTotal + partnerTotal;
  const doneAll = myDone + partnerDone;
  const bannerAmount = totalAll > 0 ? `${doneAll}/${totalAll} effectués${doneAll === totalAll ? ' ✓' : ''}` : '—';

  // Rappel local : toujours MES virements restants, même si je regarde le salaire de l'autre.
  const myPendingTransfers = useMemo(
    () =>
      (myId ? (plans[myId]?.lines ?? []) : [])
        .filter(
          (l) =>
            l.kind === 'transfer' && !transferChecks.some((c) => c.ownerId === myId && c.accountId === l.accountId)
        )
        .map((l) => ({
          label: `Vers ${accounts.find((a) => a.id === l.accountId)?.label ?? 'compte'}`,
          formattedAmount: formatAmount(l.amount),
        })),
    [plans, myId, transferChecks, accounts]
  );
  const myReminderBody = useMemo(() => describeReminderBody(myPendingTransfers), [myPendingTransfers]);

  const handleSavePaydayDay = async () => {
    const trimmed = paydayDayText.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 31)) {
      notify('Jour invalide', 'Renseigne un jour entre 1 et 31, ou laisse vide.');
      return;
    }
    const editingOwnDay = effectiveOwnerId === profile?.id;
    setSavingDay(true);
    try {
      if (editingOwnDay) {
        await updateMyPaydayDay(parsed);
        if (parsed === null) {
          await cancelPaydayReminder();
        } else {
          const granted = await requestNotificationPermission();
          if (granted) {
            await schedulePaydayReminder(parsed, myReminderBody);
          } else {
            notify('Permission refusée', "Le rappel ne pourra pas se déclencher sans autorisation de notification.");
          }
        }
        notify('Enregistré', parsed ? 'Rappel programmé chaque mois.' : 'Rappel désactivé.');
      } else {
        // Impossible de programmer/demander la permission sur l'appareil de l'autre personne
        // depuis ici — seule la valeur en base change, le rappel s'active réellement quand
        // cette personne rouvre l'app sur SON téléphone (cf. la réconciliation ci-dessous).
        await updatePartnerPaydayDay(parsed);
        notify(
          'Enregistré',
          parsed
            ? `${partnerLabel} doit ouvrir l'app sur son téléphone pour activer le rappel.`
            : 'Rappel désactivé.'
        );
      }
    } catch (err) {
      notify('Erreur', errorMessage(err));
    } finally {
      setSavingDay(false);
    }
  };

  const handleTestNotification = async () => {
    const granted = await requestNotificationPermission();
    if (!granted) {
      notify('Permission refusée', 'Autorise les notifications pour tester le rappel.');
      return;
    }
    await sendTestNotification(myReminderBody);
  };

  // Reprogramme silencieusement le rappel local si MON jour enregistré a changé — que ce soit
  // moi ou mon/ma partenaire qui l'ait modifié (édition croisée) — seulement si la permission
  // est déjà accordée, sans jamais la demander automatiquement (ça doit toujours venir d'une
  // action explicite). C'est ce mécanisme qui active effectivement le rappel côté partenaire
  // quand c'est moi qui ai renseigné son jour depuis mon téléphone.
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS === 'web' || !profile?.paydayDay) return;
      getNotificationPermissionGranted().then((granted) => {
        if (granted && profile.paydayDay) void schedulePaydayReminder(profile.paydayDay, myReminderBody);
      });
      // myReminderBody dans les deps : si l'écran reste focus (ex: on vient de cocher une case),
      // react-navigation relance ce callback immédiatement quand myReminderBody change, sans
      // attendre un nouveau focus — le rappel reste donc à jour sans appel impératif séparé.
    }, [profile?.paydayDay, myReminderBody])
  );

  const viewedPlan = effectiveOwnerId ? plans[effectiveOwnerId] : undefined;
  const viewedPerson = effectiveOwnerId === partner?.id ? partner : profile;
  const ownerName = viewedPerson?.displayName ?? 'Toi';
  const salaryAccountLabel = accountLabelOf(viewedPerson?.salaryAccountId ?? null);
  const manualActions = paydayActions
    .filter((a) => a.ownerId === effectiveOwnerId && a.amount.type !== 'envelope')
    .sort((a, b) => a.priority - b.priority);

  const handleToggleCheck = (ownerId: string, accountId: string) => {
    toggleTransferCheck(ownerId, accountId).catch((err) => notify('Erreur', errorMessage(err)));
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.pillContainer}>
        <TouchableOpacity
          style={[styles.pill, effectiveOwnerId === profile?.id && styles.pillSelected]}
          onPress={() => profile && setViewedOwnerId(profile.id)}
        >
          <Text style={[styles.pillText, effectiveOwnerId === profile?.id && styles.pillTextSelected]}>
            Mon salaire
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.pill, effectiveOwnerId === partner?.id && styles.pillSelected]}
          onPress={() => partner && setViewedOwnerId(partner.id)}
        >
          <Text style={[styles.pillText, effectiveOwnerId === partner?.id && styles.pillTextSelected]} numberOfLines={1}>
            Salaire de {partnerLabel}
          </Text>
        </TouchableOpacity>
      </View>

      {totalAll > 0 && (
        <SummaryCard
          label="Virements de ce mois-ci"
          amount={bannerAmount}
          breakdown={[
            {
              label: 'Toi',
              amount: `${myDone}/${myTotal}`,
              pct: myTotal > 0 ? `${Math.round((myDone / myTotal) * 100)}%` : '0%',
            },
            {
              label: partnerLabel,
              amount: `${partnerDone}/${partnerTotal}`,
              pct: partnerTotal > 0 ? `${Math.round((partnerDone / partnerTotal) * 100)}%` : '0%',
            },
          ]}
        />
      )}

      {viewedPlan && viewedPerson && effectiveOwnerId && (
        <View style={styles.recapCard}>
          <View style={styles.recapHeader}>
            <Landmark size={15} color={colors.primary} />
            <Text style={styles.recapTitle}>Récap des virements</Text>
            <Text style={styles.recapTotal}>{formatAmount(viewedPlan.total)}</Text>
          </View>
          {salaryAccountLabel === null && (
            <Text style={styles.recapHint}>
              Compte de versement du salaire non renseigné — choisis-le dans Paramètres pour savoir ce qui reste
              sur place.
            </Text>
          )}
          {viewedPlan.lines.map((line) => {
            const account = accountLabelOf(line.accountId);
            const amountText = formatAmount(line.amount);
            const text =
              line.kind === 'keep'
                ? `${ownerName} garde ${amountText} sur ${account}`
                : line.kind === 'transfer'
                  ? line.isRemainder
                    ? `${ownerName} verse tout le reste (${amountText}) sur ${account}`
                    : `${ownerName} vire ${amountText} vers ${account}`
                  : `${amountText} sans compte cible`;
            const checkable = line.kind === 'transfer' && line.accountId !== null;
            const checked = checkable && isChecked(effectiveOwnerId, line.accountId);
            return (
              <View key={`${line.kind}-${line.accountId}`} style={styles.recapRow}>
                {checkable ? (
                  <TouchableOpacity
                    onPress={() => handleToggleCheck(effectiveOwnerId, line.accountId as string)}
                    hitSlop={8}
                    style={styles.checkZone}
                  >
                    {checked ? (
                      <CheckCircle2 size={22} color={colors.primary} />
                    ) : (
                      <Circle size={22} color={ink(0.3)} />
                    )}
                  </TouchableOpacity>
                ) : (
                  <View style={styles.checkZone}>
                    <ArrowRight size={14} color={line.kind === 'no_account' ? colors.warning : ink(0.4)} />
                  </View>
                )}
                <View style={styles.recapRowText}>
                  <Text style={line.kind === 'no_account' ? styles.recapLineWarn : styles.recapLine}>{text}</Text>
                  <Text style={styles.recapLabels} numberOfLines={3}>
                    {line.labels.join(' · ')}
                  </Text>
                </View>
              </View>
            );
          })}
          {viewedPlan.lines.length === 0 && !loading && (
            <Text style={styles.recapHint}>
              Rien à répartir pour l'instant — renseigne le « Financée par » et le compte cible de tes enveloppes
              dans Budget.
            </Text>
          )}
          {viewedPlan.unallocated > 0.01 && (
            <View style={styles.warnRow}>
              <TriangleAlert size={14} color={colors.warning} />
              <Text style={styles.recapLineWarn}>{formatAmount(viewedPlan.unallocated)} non réparti</Text>
            </View>
          )}
          {viewedPlan.overflow > 0.01 && (
            <View style={styles.warnRow}>
              <TriangleAlert size={14} color={colors.danger} />
              <Text style={styles.recapLineDanger}>
                {formatAmount(viewedPlan.overflow)} de virements en trop par rapport au salaire
              </Text>
            </View>
          )}
          {viewedPlan.unfunded > 0.01 && (
            <View style={styles.warnRow}>
              <TriangleAlert size={14} color={colors.warning} />
              <Text style={styles.recapLabels}>
                {formatAmount(viewedPlan.unfunded)} d'enveloppes (Budget) sans « Financée par » — absents du récap.
              </Text>
            </View>
          )}
        </View>
      )}

      {Platform.OS !== 'web' && (
        <View style={styles.dayCard}>
          <TouchableOpacity
            style={styles.dayHeader}
            onPress={() => setDayFieldExpanded((v) => !v)}
            activeOpacity={0.7}
          >
            <Bell size={14} color={ink(0.45)} />
            <Text style={styles.daySummary} numberOfLines={1}>
              {reminderEnabled ? `Rappel programmé le ${dayValue}` : 'Aucun rappel programmé'}
            </Text>
            {dayFieldExpanded ? (
              <ChevronUp size={16} color={ink(0.4)} />
            ) : (
              <ChevronDown size={16} color={ink(0.4)} />
            )}
          </TouchableOpacity>
          {dayFieldExpanded && (
            <View style={styles.dayContent}>
              <View style={styles.fieldRow}>
                <Text style={styles.fieldLabel}>Rappel activé</Text>
                <AppSwitch value={reminderEnabled} onValueChange={handleToggleReminder} />
              </View>
              {reminderEnabled && (
                <View style={styles.fieldRow}>
                  <Text style={styles.fieldLabel}>Jour du mois</Text>
                  <View style={styles.stepperRow}>
                    <Stepper value={dayValue} onChange={(v) => setPaydayDayText(String(v))} min={1} max={31} />
                    {effectiveOwnerId === profile?.id && (
                      <TouchableOpacity
                        style={styles.bellButton}
                        onPress={() => void handleTestNotification()}
                        hitSlop={4}
                      >
                        <Bell size={18} color={ink(0.5)} />
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              )}
              <Button
                title={savingDay ? '...' : 'Enregistrer'}
                onPress={() => void handleSavePaydayDay()}
                disabled={savingDay}
                compact
              />
            </View>
          )}
        </View>
      )}

      {/* Virements hors enveloppes (épargne perso, prime...) — repliés : ce n'est plus le coeur de
          l'écran, le récap part des enveloppes de Budget. */}
      <View style={styles.dayCard}>
        <TouchableOpacity style={styles.dayHeader} onPress={() => setManualExpanded((v) => !v)} activeOpacity={0.7}>
          <Pencil size={14} color={ink(0.45)} />
          <Text style={styles.daySummary} numberOfLines={1}>
            Virements manuels ({manualActions.length})
          </Text>
          {manualExpanded ? <ChevronUp size={16} color={ink(0.4)} /> : <ChevronDown size={16} color={ink(0.4)} />}
        </TouchableOpacity>
        {manualExpanded && (
          <View style={styles.dayContent}>
            {manualActions.map((action) => (
              <TouchableOpacity
                key={action.id}
                style={styles.manualRow}
                onPress={() =>
                  navigation.navigate('PaydayActionForm', { actionId: action.id, ownerId: action.ownerId })
                }
              >
                <View style={styles.recapRowText}>
                  <Text style={styles.recapLine}>{action.label}</Text>
                  <Text style={styles.recapLabels}>
                    {describeManualAmount(action.amount)}
                    {action.accountId ? ` · ${accountLabelOf(action.accountId) ?? 'compte supprimé'}` : ''}
                  </Text>
                </View>
                <Pencil size={16} color={ink(0.45)} />
              </TouchableOpacity>
            ))}
            <Button
              title="+ Ajouter un virement manuel"
              onPress={() => effectiveOwnerId && navigation.navigate('PaydayActionForm', { ownerId: effectiveOwnerId })}
              compact
            />
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 48, gap: 14 },
  pillContainer: {
    flexDirection: 'row',
    backgroundColor: colors.section,
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  pill: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  pillSelected: { backgroundColor: colors.primary },
  pillText: { fontFamily: fonts.semiBold, fontSize: 12.5, color: ink(0.55) },
  pillTextSelected: { color: '#fff', fontFamily: fonts.bold },
  // Repliées par défaut (juste un résumé + chevron) — config rarement consultée, elle ne doit
  // pas peser visuellement au milieu de l'écran.
  dayCard: { borderRadius: 14, backgroundColor: colors.section },
  dayHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 12 },
  daySummary: { flex: 1, fontFamily: fonts.semiBold, fontSize: 12.5, color: ink(0.55) },
  dayContent: { paddingHorizontal: 12, paddingBottom: 12, gap: 12 },
  fieldRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  fieldLabel: { fontFamily: fonts.semiBold, fontSize: 12.5, color: ink(0.6) },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bellButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  recapCard: { borderRadius: 14, backgroundColor: colors.section, padding: 14, gap: 10 },
  recapHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recapTitle: { flex: 1, fontFamily: fonts.bold, fontSize: 13.5, color: colors.ink },
  recapTotal: { fontFamily: fonts.semiBold, fontSize: 12.5, color: ink(0.55) },
  recapHint: { fontFamily: fonts.medium, fontSize: 11.5, color: ink(0.55) },
  recapRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  recapRowText: { flex: 1 },
  recapLine: { fontFamily: fonts.semiBold, fontSize: 13, color: colors.ink },
  recapLineWarn: { fontFamily: fonts.semiBold, fontSize: 13, color: colors.warning },
  recapLineDanger: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
  recapLabels: { fontFamily: fonts.medium, fontSize: 11, color: ink(0.5), marginTop: 1, flexShrink: 1 },
  warnRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  checkZone: { width: 28, minHeight: 24, alignItems: 'center', justifyContent: 'center' },
  manualRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
});
