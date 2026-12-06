import { useLayoutEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/RootNavigator';
import { useStore } from '@/store/useStore';
import { confirmAction, errorMessage, notify } from '@/lib/alert';
import { colors, ink } from '@/theme/colors';
import { fonts, type } from '@/theme/typography';
import SectionCard from '@/components/ui/SectionCard';
import Chip, { ChipRow } from '@/components/ui/Chip';
import Button from '@/components/ui/Button';

type Props = NativeStackScreenProps<RootStackParamList, 'AccountForm'>;

export default function AccountFormScreen({ route, navigation }: Props) {
  const profile = useStore((s) => s.profile);
  const partner = useStore((s) => s.partner);
  const accounts = useStore((s) => s.accounts);
  const createAccount = useStore((s) => s.createAccount);
  const updateAccount = useStore((s) => s.updateAccount);
  const deleteAccount = useStore((s) => s.deleteAccount);

  const { accountId } = route.params ?? {};
  const existing = accountId ? accounts.find((a) => a.id === accountId) : undefined;

  const [label, setLabel] = useState(existing?.label ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [ownerId, setOwnerId] = useState(existing?.ownerId ?? profile?.id ?? '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    const trimmedLabel = label.trim();
    if (trimmedLabel === '') {
      notify('Nom manquant', 'Donne un nom à ce compte.');
      return;
    }
    if (!ownerId) {
      notify('Responsable manquant', 'Choisis à qui appartient ce compte.');
      return;
    }

    setSaving(true);
    try {
      const input = { label: trimmedLabel, description: description.trim() || null, ownerId };
      if (existing) {
        await updateAccount(existing.id, input);
      } else {
        await createAccount(input);
      }
      navigation.goBack();
    } catch (err) {
      notify('Erreur', errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!existing) return;
    confirmAction('Supprimer le compte', `Supprimer "${existing.label}" ?`, async () => {
      try {
        await deleteAccount(existing.id);
        navigation.goBack();
      } catch (err) {
        notify('Erreur', errorMessage(err));
      }
    });
  };

  useLayoutEffect(() => {
    navigation.setOptions({
      title: existing ? 'Modifier le compte' : 'Nouveau compte',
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
  }, [navigation, existing, saving, label, description, ownerId]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SectionCard label="Détails">
        <Text style={styles.fieldLabel}>Nom</Text>
        <TextInput
          style={styles.input}
          placeholder="Ex : Compte commun Fortuneo"
          value={label}
          onChangeText={setLabel}
        />

        <Text style={styles.fieldLabel}>Description (optionnel)</Text>
        <TextInput
          style={styles.input}
          placeholder="Ex : Trade Republic"
          value={description}
          onChangeText={setDescription}
          multiline
        />

        <Text style={styles.fieldLabel}>Responsable</Text>
        <ChipRow>
          {profile && <Chip label="Moi" selected={ownerId === profile.id} onPress={() => setOwnerId(profile.id)} />}
          {partner && (
            <Chip
              label={partner.displayName}
              selected={ownerId === partner.id}
              onPress={() => setOwnerId(partner.id)}
            />
          )}
        </ChipRow>
      </SectionCard>

      {existing && <Button title="Supprimer le compte" variant="text-danger" onPress={handleDelete} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, gap: 14, paddingBottom: 48 },
  headerAction: { fontFamily: fonts.semiBold, fontSize: 14.5, color: ink(0.55), paddingHorizontal: 4 },
  headerActionPrimary: { color: colors.primary, fontFamily: fonts.bold },
  headerActionDisabled: { opacity: 0.5 },
  fieldLabel: { ...type.fieldLabel, color: ink(0.6) },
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
});
