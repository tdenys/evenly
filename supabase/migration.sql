-- Budget Couple — schéma initial + RLS
-- À coller dans le SQL Editor du dashboard Supabase et exécuter une seule fois.

create table couples (
  id uuid primary key default gen_random_uuid(),
  invite_code text not null unique,
  created_at timestamptz not null default now()
);

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  couple_id uuid references couples(id),
  created_at timestamptz not null default now()
);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  payer_id uuid not null references profiles(id),
  amount numeric(10,2) not null check (amount > 0),
  category text not null,
  label text,
  created_at timestamptz not null default now()
);

create table settlements (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  from_user uuid not null references profiles(id),
  to_user uuid not null references profiles(id),
  amount numeric(10,2) not null,
  created_at timestamptz not null default now()
);

-- Crée automatiquement la ligne `profiles` dès qu'un utilisateur s'inscrit.
-- Tourne dans la même transaction que l'insert dans auth.users (trigger), donc pas de
-- course possible avec un insert séparé fait depuis le client juste après signUp().
create function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', 'Utilisateur'));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Helper: couple_id de l'utilisateur connecté
create function auth_couple_id()
returns uuid
language sql
security definer
set search_path = public
stable
as $$
  select couple_id from profiles where id = auth.uid();
$$;

-- Créer un couple. security definer : la policy "select own couple" n'autorise à lire
-- que le couple déjà lié au profil, or juste après l'insert le profil n'est pas encore
-- lié — un insert().select() direct depuis le client échouerait donc côté RLS. On fait
-- l'insert + la liaison du profil dans la même transaction serveur, comme join_couple().
create function create_couple(p_invite_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  insert into couples (invite_code) values (p_invite_code) returning id into v_couple_id;
  update profiles set couple_id = v_couple_id where id = auth.uid();
  return v_couple_id;
end;
$$;

-- Rejoindre un couple par code d'invitation.
-- security definer : le client n'a pas le droit de SELECT la table `couples` par code
-- (RLS ne l'autorise que pour son propre couple une fois lié), donc le lookup + la
-- mise à jour du profil passent par cette fonction plutôt que par des requêtes directes.
create function join_couple(p_invite_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  select id into v_couple_id from couples where invite_code = p_invite_code;

  if v_couple_id is null then
    raise exception 'invite code not found';
  end if;

  update profiles set couple_id = v_couple_id where id = auth.uid();

  return v_couple_id;
end;
$$;

alter table couples enable row level security;
alter table profiles enable row level security;
alter table expenses enable row level security;
alter table settlements enable row level security;

-- couples: un utilisateur ne peut voir que son propre couple une fois lié.
-- Création (create_couple) et jonction (join_couple) passent par des fonctions
-- security definer, donc aucune policy INSERT n'est nécessaire ici.
create policy "select own couple" on couples
  for select to authenticated using (id = auth_couple_id());

-- profiles: un utilisateur voit son profil + celui de son partenaire, et gère le sien
create policy "select own or partner profile" on profiles
  for select to authenticated using (id = auth.uid() or couple_id = auth_couple_id());

create policy "insert own profile" on profiles
  for insert to authenticated with check (id = auth.uid());

create policy "update own profile" on profiles
  for update to authenticated using (id = auth.uid());

-- expenses: visibles/insérables uniquement pour le couple de l'utilisateur
create policy "select couple expenses" on expenses
  for select to authenticated using (couple_id = auth_couple_id());

create policy "insert couple expenses" on expenses
  for insert to authenticated with check (couple_id = auth_couple_id() and payer_id = auth.uid());

-- settlements: pareil
create policy "select couple settlements" on settlements
  for select to authenticated using (couple_id = auth_couple_id());

create policy "insert couple settlements" on settlements
  for insert to authenticated with check (couple_id = auth_couple_id());

grant execute on function join_couple(text) to authenticated;
grant execute on function create_couple(text) to authenticated;

-- Le rôle `authenticated` a besoin du droit SQL brut sur les tables en plus des policies RLS
-- (RLS restreint les lignes visibles/écrivables, il ne remplace pas le GRANT lui-même).
-- couples/profiles n'ont besoin que de SELECT côté client : la création/liaison passe par
-- les fonctions security definer ci-dessus.
grant select on couples to authenticated;
grant select, update on profiles to authenticated;
grant select, insert on expenses to authenticated;
grant select, insert on settlements to authenticated;

-- Realtime: permet à Supabase Realtime de streamer les inserts sur ces tables
alter publication supabase_realtime add table expenses;
alter publication supabase_realtime add table settlements;

-- ============================================================
-- V2 — Waterfall (enveloppes seules, sans règles/goals/pots)
-- ============================================================

alter table profiles add column net_income numeric(10,2) not null default 0;

create table envelopes (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  label text not null,
  emoji text not null default '💰',
  priority int not null,
  allocation jsonb not null, -- sérialisation directe du type Amount (src/core/waterfall/types.ts)
  created_at timestamptz not null default now()
);

alter table envelopes enable row level security;

create policy "select couple envelopes" on envelopes
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple envelopes" on envelopes
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "update couple envelopes" on envelopes
  for update to authenticated using (couple_id = auth_couple_id());
create policy "delete couple envelopes" on envelopes
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, update, delete on envelopes to authenticated;

-- ============================================================
-- V2 — Sous-enveloppes récursives
-- ============================================================

alter table envelopes add column parent_id uuid references envelopes(id) on delete cascade;

-- ============================================================
-- V2 — Activer / désactiver une enveloppe (matelas de sécurité plein, etc.)
-- ============================================================

alter table envelopes add column enabled boolean not null default true;

-- ============================================================
-- V2 — Modifier le revenu du/de la partenaire (les 2 salaires éditables
-- depuis n'importe quel compte)
-- ============================================================

-- security definer : la policy "update own profile" n'autorise que id = auth.uid(), et on ne
-- veut pas l'élargir à toute la ligne du/de la partenaire (label, couple_id...) juste pour ce
-- besoin — cette fonction ne touche donc que la colonne net_income, et seulement pour le/la
-- partenaire du même couple que l'appelant.
create function update_partner_income(p_net_income numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  select couple_id into v_couple_id from profiles where id = auth.uid();
  if v_couple_id is null then
    raise exception 'not in a couple';
  end if;

  update profiles set net_income = p_net_income
  where couple_id = v_couple_id and id <> auth.uid();
end;
$$;

grant execute on function update_partner_income(numeric) to authenticated;

-- ============================================================
-- V2 — Payday Flow (dispatch de salaire)
-- ============================================================

create table payday_actions (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  owner uuid not null references profiles(id), -- de qui est ce salaire
  label text not null,
  priority int not null,
  amount jsonb not null, -- sérialisation directe de PaydayAmount (src/core/payday/types.ts)
  created_at timestamptz not null default now()
);

alter table payday_actions enable row level security;

-- Policies larges comme envelopes : n'importe quel membre du couple peut gérer les actions des
-- deux personnes (cohérent avec update_partner_income ci-dessus).
create policy "select couple payday actions" on payday_actions
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple payday actions" on payday_actions
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "update couple payday actions" on payday_actions
  for update to authenticated using (couple_id = auth_couple_id());
create policy "delete couple payday actions" on payday_actions
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, update, delete on payday_actions to authenticated;

-- ============================================================
-- V2 — Lier une enveloppe au Payday Flow ("financée par")
-- ============================================================

alter table envelopes add column funded_by text; -- 'A' | 'B' | 'both' | null

-- ============================================================
-- V2 — Rappel de versement (notification locale mensuelle)
-- ============================================================

alter table profiles add column payday_day integer check (payday_day between 1 and 31);

-- ============================================================
-- V2 — Jour de versement éditable depuis n'importe quel compte
-- ============================================================

-- Même principe que update_partner_income : la policy "update own profile" n'autorise que
-- id = auth.uid(), donc modifier le jour du/de la partenaire passe par ce RPC security definer.
-- Note : le rappel local ne peut se programmer que sur l'appareil de la personne concernée —
-- si on modifie le jour du/de la partenaire depuis son propre téléphone, la programmation
-- effective se fera seulement quand cette personne rouvrira l'app sur SON appareil (voir la
-- réconciliation dans PaydayScreen.tsx).
create function update_partner_payday_day(p_payday_day integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  select couple_id into v_couple_id from profiles where id = auth.uid();
  if v_couple_id is null then
    raise exception 'not in a couple';
  end if;

  update profiles set payday_day = p_payday_day
  where couple_id = v_couple_id and id <> auth.uid();
end;
$$;

grant execute on function update_partner_payday_day(integer) to authenticated;

-- ============================================================
-- V2 — Description libre sur une action Payday
-- ============================================================

alter table payday_actions add column description text not null default '';

-- ============================================================
-- V2 — Abonnements (registre autonome, pas lié à Waterfall/Répartition)
-- ============================================================

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  title text not null,
  cost numeric(10,2) not null check (cost >= 0),
  frequency text not null check (frequency in ('weekly','monthly','quarterly','yearly')),
  category text not null default '',
  assigned_to text not null check (assigned_to in ('A','B','both')),
  created_at timestamptz not null default now()
);

alter table subscriptions enable row level security;

-- Policies larges comme envelopes/payday_actions : n'importe quel membre du couple gère tous
-- les abonnements.
create policy "select couple subscriptions" on subscriptions
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple subscriptions" on subscriptions
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "update couple subscriptions" on subscriptions
  for update to authenticated using (couple_id = auth_couple_id());
create policy "delete couple subscriptions" on subscriptions
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, update, delete on subscriptions to authenticated;

-- ============================================================
-- V2 — Prénom (display_name) éditable depuis n'importe quel compte
-- ============================================================

-- Même principe que update_partner_income / update_partner_payday_day : la policy
-- "update own profile" n'autorise que id = auth.uid(), donc modifier le prénom du/de la
-- partenaire passe par ce RPC security definer, qui ne touche que sa colonne display_name.
create function update_partner_display_name(p_display_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  select couple_id into v_couple_id from profiles where id = auth.uid();
  if v_couple_id is null then
    raise exception 'not in a couple';
  end if;

  update profiles set display_name = p_display_name
  where couple_id = v_couple_id and id <> auth.uid();
end;
$$;

grant execute on function update_partner_display_name(text) to authenticated;

-- ============================================================
-- V2 — Comptes de destination (liste paramétrable par l'utilisateur)
-- ============================================================

create table accounts (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  label text not null,
  created_at timestamptz not null default now()
);

alter table accounts enable row level security;

-- Policies larges comme subscriptions/envelopes/payday_actions : n'importe quel membre du
-- couple gère tous les comptes.
create policy "select couple accounts" on accounts
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple accounts" on accounts
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "update couple accounts" on accounts
  for update to authenticated using (couple_id = auth_couple_id());
create policy "delete couple accounts" on accounts
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, update, delete on accounts to authenticated;

-- ============================================================
-- V2 — Lier un compte de destination à une action Payday
-- ============================================================

-- Nullable + on delete set null : contrairement à envelopes.parent_id (cascade), supprimer un
-- compte ne doit jamais supprimer les actions qui pointaient dessus — elles perdent juste leur
-- compte affiché (redevient "Aucun"), l'utilisateur peut leur en réassigner un autre ensuite.
alter table payday_actions add column account_id uuid references accounts(id) on delete set null;

-- ============================================================
-- V2 — Historique budgétaire (snapshots mensuels du Waterfall)
-- ============================================================

create table budget_snapshots (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  period date not null, -- 1er jour du mois clôturé, ex: '2026-07-01'
  total_income numeric not null,
  income_a numeric not null,
  income_b numeric not null,
  envelopes jsonb not null, -- arbre EnvelopeSnapshot[] figé (label/emoji/montant au moment T)
  created_at timestamptz not null default now(),
  unique (couple_id, period)
);

alter table budget_snapshots enable row level security;

create policy "select couple budget_snapshots" on budget_snapshots
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple budget_snapshots" on budget_snapshots
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "update couple budget_snapshots" on budget_snapshots
  for update to authenticated using (couple_id = auth_couple_id());
create policy "delete couple budget_snapshots" on budget_snapshots
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, update, delete on budget_snapshots to authenticated;

-- ============================================================
-- V2 — Checklist de virement mensuelle (payday_checks)
-- ============================================================

create table payday_checks (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  action_id uuid not null references payday_actions(id) on delete cascade,
  period date not null, -- 1er jour du mois, ex: '2026-07-01'
  checked_at timestamptz not null default now(),
  unique (action_id, period)
);

alter table payday_checks enable row level security;

-- Pas de policy "update" : cocher/décocher est modélisé par la PRÉSENCE de la ligne (insert
-- pour cocher, delete pour décocher) — aucun code n'émet jamais d'UPDATE sur cette table,
-- contrairement à budget_snapshots dont l'upsert déclenche une UPDATE en interne.
create policy "select couple payday_checks" on payday_checks
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple payday_checks" on payday_checks
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "delete couple payday_checks" on payday_checks
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, delete on payday_checks to authenticated;

-- ============================================================
-- V2 — Objectifs d'enveloppe (montant cible + solde saisi à la main)
-- ============================================================

alter table envelopes add column goal_target numeric(10,2) check (goal_target is null or goal_target > 0);
alter table envelopes add column goal_current numeric(10,2) check (goal_current is null or goal_current >= 0);
-- Les deux colonnes sont nulles ensemble ou renseignées ensemble — "cible sans solde" (ou
-- l'inverse) ne doit jamais être un état représentable, même côté DB.
alter table envelopes add constraint envelopes_goal_consistency
  check ((goal_target is null) = (goal_current is null));

-- ============================================================
-- V2 — Lier un abonnement à une enveloppe de destination
-- ============================================================

-- Nullable + on delete set null : comme payday_actions.account_id, pas comme
-- envelopes.parent_id (cascade) — supprimer une enveloppe ne doit jamais supprimer les
-- abonnements qui pointaient dessus, ils repassent juste à "Aucune".
alter table subscriptions add column envelope_id uuid references envelopes(id) on delete set null;

-- ============================================================
-- V2 — Waterfall daté (un budget indépendant par mois/année)
-- ============================================================

-- DEFAULT volatile (now()) : évalué UNE SEULE FOIS au moment de l'ALTER TABLE pour backfiller
-- toutes les lignes existantes à la même valeur (le mois réel où la migration est collée) — les
-- enveloppes actuelles deviennent "le budget de ce mois-ci". Reste aussi le default vivant pour
-- tout futur insert qui omettrait la colonne (filet de sécurité, jamais utilisé en pratique :
-- l'app envoie toujours period explicitement).
alter table envelopes add column period date not null default (date_trunc('month', now()))::date;

-- ============================================================
-- V2 — Comptes : description + responsable, et compte de versement du salaire
-- ============================================================

-- Nullable (pas de backfill possible pour les comptes déjà créés) : l'app impose le choix d'un
-- responsable dans le formulaire pour toute création/édition à partir de maintenant, mais un
-- compte créé avant cette migration peut rester sans responsable jusqu'à édition manuelle.
alter table accounts add column description text;
alter table accounts add column owner_id uuid references profiles(id);

-- Sur quel compte arrive le salaire de la personne — nullable (pas encore renseigné par
-- défaut), on delete set null comme payday_actions.account_id : supprimer le compte ne doit
-- jamais empêcher la suppression, juste faire revenir ce profil à "Aucun".
alter table profiles add column salary_account_id uuid references accounts(id) on delete set null;

-- Même principe que update_partner_payday_day : la policy "update own profile" n'autorise que
-- id = auth.uid(), donc modifier le compte de versement du/de la partenaire passe par ce RPC
-- security definer.
create function update_partner_salary_account(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_couple_id uuid;
begin
  select couple_id into v_couple_id from profiles where id = auth.uid();
  if v_couple_id is null then
    raise exception 'not in a couple';
  end if;

  update profiles set salary_account_id = p_account_id
  where couple_id = v_couple_id and id <> auth.uid();
end;
$$;

grant execute on function update_partner_salary_account(uuid) to authenticated;

-- ============================================================
-- V2 — Enveloppes : compte cible (récap des virements de Répartition)
-- ============================================================

-- Compte bancaire sur lequel l'argent de l'enveloppe doit atterrir. Nullable (pas de backfill),
-- on delete set null comme payday_actions.account_id : supprimer le compte ne bloque rien, l'enveloppe
-- repasse simplement à "Aucun".
alter table envelopes add column account_id uuid references accounts(id) on delete set null;

-- ============================================================
-- V2 — Checklist de virement par compte (remplace payday_checks)
-- ============================================================

-- Le récap de Répartition part des enveloppes de Budget et regroupe les virements par compte :
-- une coche porte donc sur (personne, compte de destination) pour le mois, plus sur une action.
-- Même principe que payday_checks : la présence de la ligne EST l'état coché (pas de policy
-- update). payday_checks reste en place, simplement plus lue par l'app.
create table transfer_checks (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references couples(id),
  owner_id uuid not null references profiles(id),
  account_id uuid not null references accounts(id) on delete cascade,
  period date not null, -- 1er jour du mois, ex: '2026-07-01'
  checked_at timestamptz not null default now(),
  unique (owner_id, account_id, period)
);

alter table transfer_checks enable row level security;

create policy "select couple transfer_checks" on transfer_checks
  for select to authenticated using (couple_id = auth_couple_id());
create policy "insert couple transfer_checks" on transfer_checks
  for insert to authenticated with check (couple_id = auth_couple_id());
create policy "delete couple transfer_checks" on transfer_checks
  for delete to authenticated using (couple_id = auth_couple_id());

grant select, insert, delete on transfer_checks to authenticated;

-- Nettoyage optionnel : les actions "liées à une enveloppe" ne sont plus utilisées (le récap
-- lit directement les enveloppes). Les supprimer évite des lignes invisibles en base.
-- delete from payday_actions where amount ->> 'type' = 'envelope';
