import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ChevronRight, Plus } from 'lucide-react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/RootNavigator';
import { useStore } from '@/store/useStore';
import { confirmAction, errorMessage, notify } from '@/lib/alert';
import { checkAndApplyUpdate, getCurrentUpdateInfo } from '@/lib/updates';
import { colors, ink, withOpacity } from '@/theme/colors';
import { fonts } from '@/theme/typography';
import Chip, { ChipRow } from '@/components/ui/Chip';
import Button from '@/components/ui/Button';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

// Couleurs de personne stables (A/B, jamais "moi"/"partenaire") — locales à ce fichier, même
// précédent que IncomeFormScreen.tsx (la palette globale n'a plus de duo de couleurs par
// personne, voir theme/colors.ts).
const PERSON_ACCENTS = { A: colors.primary, B: '#7C3AED' } as const;

interface NameFieldProps {
  label: string;
  displayName: string;
  accent: string;
  onSave: (displayName: string) => Promise<void>;
}

/** Le prénom affiché pour une personne, éditable depuis n'importe quel compte (voir
 * updatePartnerDisplayName), resynchronisé si l'autre appareil le modifie entre-temps. */
function NameField({ label, displayName, accent, onSave }: NameFieldProps) {
  const [text, setText] = useState(displayName);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (text !== displayName) setText(displayName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayName]);

  const handleSave = async () => {
    const trimmed = text.trim();
    if (trimmed === '') {
      notify('Prénom invalide', 'Renseigne un prénom.');
      return;
    }
    setSaving(true);
    try {
      await onSave(trimmed);
      notify('Enregistré', 'Le prénom a été mis à jour.');
    } catch (err) {
      notify('Erreur', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[styles.card, { backgroundColor: withOpacity(accent, 0.1), borderColor: withOpacity(accent, 0.2) }]}>
      <View style={styles.cardHeader}>
        <View style={[styles.dot, { backgroundColor: accent }]} />
        <Text style={styles.label}>{label}</Text>
      </View>
      <TextInput style={styles.input} value={text} onChangeText={setText} autoCapitalize="words" />
      <Button
        title={saving ? 'Enregistrement...' : 'Enregistrer'}
        onPress={() => void handleSave()}
        disabled={saving}
        compact
        color={accent}
      />
    </View>
  );
}

function describeUpdateStatus(): string {
  const info = getCurrentUpdateInfo();
  if (!info) return 'Version de développement';
  if (info.isEmbeddedLaunch || !info.createdAt) return 'Version installée (dernier build)';
  return `Mise à jour du ${info.createdAt.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function UpdateSection() {
  const [checking, setChecking] = useState(false);

  const handleCheck = async () => {
    setChecking(true);
    try {
      const result = await checkAndApplyUpdate();
      // 'updated' n'est en pratique jamais lu ici : checkAndApplyUpdate() redémarre l'app
      // (reloadAsync) avant que cette ligne ne s'exécute si une mise à jour est trouvée.
      if (result === 'up-to-date') {
        notify('À jour', "Tu as déjà la dernière version.");
      } else if (result === 'unavailable') {
        notify('Indisponible', "Les mises à jour ne sont pas disponibles ici (version de développement).");
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.label}>Mises à jour</Text>
      </View>
      <Text style={styles.updateStatus}>{describeUpdateStatus()}</Text>
      <Button
        title={checking ? 'Vérification...' : 'Vérifier les mises à jour'}
        onPress={() => void handleCheck()}
        disabled={checking}
        variant="outline"
        compact
      />
    </View>
  );
}

function AccountsSection({ navigation }: { navigation: Props['navigation'] }) {
  const accounts = useStore((s) => s.accounts);
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const loadAccounts = useStore((s) => s.loadAccounts);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const ownerName = (ownerId: string | null) => {
    if (ownerId === profile?.id) return 'Moi';
    if (ownerId === partner?.id) return partner?.displayName;
    return 'Non assigné';
  };

  return (
    <View style={styles.card}>
      {accounts.map((acc) => (
        <TouchableOpacity
          key={acc.id}
          style={styles.accountRow}
          onPress={() => navigation.navigate('AccountForm', { accountId: acc.id })}
        >
          <View style={styles.accountInfo}>
            <Text style={styles.accountLabel} numberOfLines={1}>
              {acc.label}
            </Text>
            <Text style={styles.accountMeta} numberOfLines={1}>
              {ownerName(acc.ownerId)}
              {acc.description ? ` · ${acc.description}` : ''}
            </Text>
          </View>
          <ChevronRight size={18} color={ink(0.3)} />
        </TouchableOpacity>
      ))}
      <Button
        title="Ajouter un compte"
        onPress={() => navigation.navigate('AccountForm', undefined)}
        variant="outline"
        compact
        icon={<Plus size={15} color={colors.primary} strokeWidth={2.5} />}
      />
    </View>
  );
}

function SalaryAccountSection() {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const accounts = useStore((s) => s.accounts);
  const updateMySalaryAccount = useStore((s) => s.updateMySalaryAccount);
  const updatePartnerSalaryAccount = useStore((s) => s.updatePartnerSalaryAccount);

  const handlePick = async (onSave: (accountId: string | null) => Promise<void>, accountId: string | null) => {
    try {
      await onSave(accountId);
    } catch (err) {
      notify('Erreur', errorMessage(err));
    }
  };

  return (
    <View style={styles.card}>
      <View style={[styles.cardHeader, { marginBottom: 0 }]}>
        <View style={[styles.dot, { backgroundColor: PERSON_ACCENTS.A }]} />
        <Text style={styles.label}>Mon salaire arrive sur</Text>
      </View>
      <ChipRow>
        <Chip
          label="Aucun"
          selected={profile?.salaryAccountId == null}
          onPress={() => void handlePick(updateMySalaryAccount, null)}
        />
        {accounts.map((acc) => (
          <Chip
            key={acc.id}
            label={acc.label}
            selected={profile?.salaryAccountId === acc.id}
            onPress={() => void handlePick(updateMySalaryAccount, acc.id)}
          />
        ))}
      </ChipRow>

      <View style={[styles.cardHeader, { marginBottom: 0 }]}>
        <View style={[styles.dot, { backgroundColor: PERSON_ACCENTS.B }]} />
        <Text style={styles.label}>Le salaire de {partner?.displayName ?? 'ton/ta partenaire'} arrive sur</Text>
      </View>
      <ChipRow>
        <Chip
          label="Aucun"
          selected={partner?.salaryAccountId == null}
          onPress={() => void handlePick(updatePartnerSalaryAccount, null)}
        />
        {accounts.map((acc) => (
          <Chip
            key={acc.id}
            label={acc.label}
            selected={partner?.salaryAccountId === acc.id}
            onPress={() => void handlePick(updatePartnerSalaryAccount, acc.id)}
          />
        ))}
      </ChipRow>

      {accounts.length === 0 && (
        <Text style={styles.updateStatus}>Ajoute d'abord un compte ci-dessus pour pouvoir le choisir ici.</Text>
      )}
    </View>
  );
}

function SignOutSection() {
  const signOut = useStore((s) => s.signOut);
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = () => {
    confirmAction('Se déconnecter', 'Tu devras te reconnecter pour accéder à nouveau à l\'app.', async () => {
      setSigningOut(true);
      try {
        // Le changement de session déclenche onAuthStateChange (voir useStore.ts::init), qui
        // repasse status à 'signedOut' — RootNavigator affiche alors l'écran de connexion tout
        // seul, pas besoin d'un navigation.navigate ici.
        await signOut();
      } catch (err) {
        notify('Erreur', errorMessage(err));
        setSigningOut(false);
      }
    });
  };

  return <Button title="Se déconnecter" onPress={handleSignOut} disabled={signingOut} variant="text-danger" />;
}

export default function SettingsScreen({ navigation }: Props) {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const updateMyDisplayName = useStore((s) => s.updateMyDisplayName);
  const updatePartnerDisplayName = useStore((s) => s.updatePartnerDisplayName);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionLabel text="Prénoms" />
      <NameField
        label="Mon prénom"
        displayName={profile?.displayName ?? ''}
        accent={PERSON_ACCENTS.A}
        onSave={updateMyDisplayName}
      />
      <NameField
        label={`Prénom de ${partner?.displayName ?? 'ton/ta partenaire'}`}
        displayName={partner?.displayName ?? ''}
        accent={PERSON_ACCENTS.B}
        onSave={updatePartnerDisplayName}
      />

      <SectionLabel text="Comptes" />
      <AccountsSection navigation={navigation} />

      <SectionLabel text="Versement du salaire" />
      <SalaryAccountSection />

      <SectionLabel text="Application" />
      <UpdateSection />

      <SectionLabel text="Session" />
      <SignOutSection />
    </ScrollView>
  );
}

function SectionLabel({ text }: { text: string }) {
  return <Text style={styles.sectionLabel}>{text}</Text>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, gap: 14, paddingBottom: 48 },
  sectionLabel: {
    fontFamily: fonts.bold,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    color: ink(0.42),
  },
  card: {
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.section,
    padding: 16,
    gap: 12,
  },
  updateStatus: { fontFamily: fonts.medium, fontSize: 13, color: ink(0.55) },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  accountInfo: { flex: 1, marginRight: 8, gap: 2 },
  accountLabel: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
  accountMeta: { fontFamily: fonts.medium, fontSize: 12, color: ink(0.45) },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  label: { fontFamily: fonts.bold, fontSize: 13, color: ink(0.65) },
  input: {
    borderWidth: 1.5,
    borderColor: colors.borderInput,
    borderRadius: 10,
    backgroundColor: colors.surface,
    padding: 12,
    fontFamily: fonts.medium,
    fontSize: 16,
    color: colors.ink,
  },
});
