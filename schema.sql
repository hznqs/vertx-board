-- ============================================================================
-- VertX Board — schema do banco (Supabase)
-- ----------------------------------------------------------------------------
-- PARA UM PROJETO SUPABASE NOVO, criado só para o quadro.
-- NÃO rode isto no projeto do CRMVERTX.
--
-- Como rodar: Supabase Dashboard → SQL Editor → New query → cole este
-- arquivo inteiro → Run. Pode rodar de novo sem medo: é idempotente
-- (não duplica tabelas, políticas nem publicação).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.boards (
  id         text primary key,
  name       text        not null default 'Quadro sem nome',
  space      text        not null default 'Projetos',
  scale      numeric     not null default 1,
  pan_x      numeric     not null default 60,
  pan_y      numeric     not null default 40,
  note       text        not null default '',
  versions   jsonb       not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text,
  archived_at timestamptz,
  constraint boards_name_len check (char_length(name) <= 120),
  constraint boards_space_len check (char_length(space) <= 40),
  constraint boards_note_len check (char_length(note) <= 5000),
  constraint boards_scale_range check (scale >= 0.1 and scale <= 4),
  constraint boards_pan_range check (pan_x >= -100000 and pan_x <= 100000 and pan_y >= -100000 and pan_y <= 100000)
);

-- Para instalações que já rodaram uma versão antiga deste schema:
alter table public.boards add column if not exists archived_at timestamptz;

create table if not exists public.board_elements (
  board_id   text        not null references public.boards(id) on delete cascade,
  element_id text        not null,
  data       jsonb       not null,
  ord        integer     not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (board_id, element_id),
  constraint board_elements_id_len check (char_length(element_id) <= 64)
);

create index if not exists board_elements_board_idx
  on public.board_elements (board_id, ord);

-- ---------------------------------------------------------------------------
-- updated_at automático (o servidor carimba a hora; é ela que ordena o
-- last-write-wins quando duas pessoas editam o mesmo elemento)
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists boards_set_updated_at on public.boards;
create trigger boards_set_updated_at
  before update on public.boards
  for each row execute function public.set_updated_at();

drop trigger if exists board_elements_set_updated_at on public.board_elements;
create trigger board_elements_set_updated_at
  before update on public.board_elements
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Segurança (mesmo endurecimento da migração migrations/002-security.sql):
-- validação de conteúdo, tetos de quantidade e trava contra destruição
-- em massa. Sem login: qualquer pessoa com o link continua podendo editar;
-- isto é fricção + limite de dano, não controle de acesso.
-- ---------------------------------------------------------------------------
create or replace function public.vertx_board_validate()
returns trigger as $$
begin
  if pg_column_size(NEW.versions) > 200000 then
    raise exception 'vertx_board: versões grandes demais (máximo 200 KB por quadro)';
  end if;
  return NEW;
end;
$$ language plpgsql;

create or replace function public.vertx_board_element_validate()
returns trigger as $$
declare
  v_type text := NEW.data ->> 'type';
  v_text text;
  v_num numeric;
begin
  if pg_column_size(NEW.data) > 4000000 then
    raise exception 'vertx_board: elemento grande demais (máximo 4 MB)';
  end if;
  if v_type is null or v_type not in
    ('sticky','text','shape','card','table','doc','kanban','timeline','frame','comment','vote','connector','pen','link','image') then
    raise exception 'vertx_board: tipo de elemento inválido';
  end if;
  v_text := NEW.data ->> 'text';
  if v_text is not null and char_length(v_text) > 5000 then raise exception 'vertx_board: texto longo demais (máximo 5000)'; end if;
  v_text := NEW.data ->> 'desc';
  if v_text is not null and char_length(v_text) > 5000 then raise exception 'vertx_board: descrição longa demais (máximo 5000)'; end if;
  v_text := NEW.data ->> 'title';
  if v_text is not null and char_length(v_text) > 200 then raise exception 'vertx_board: título longo demais (máximo 200)'; end if;
  v_text := NEW.data ->> 'tag';
  if v_text is not null and char_length(v_text) > 40 then raise exception 'vertx_board: tag longa demais (máximo 40)'; end if;
  v_text := NEW.data ->> 'label';
  if v_text is not null and char_length(v_text) > 120 then raise exception 'vertx_board: rótulo longo demais (máximo 120)'; end if;
  v_text := NEW.data ->> 'url';
  if v_text is not null and v_text <> '' then
    if char_length(v_text) > 2000 or v_text !~* '^(https?://|mailto:)' then
      raise exception 'vertx_board: url inválida (só http/https/mailto)';
    end if;
  end if;
  if v_type = 'image' then
    v_text := NEW.data ->> 'src';
    if v_text is null or v_text !~ '^data:image/' then raise exception 'vertx_board: imagem inválida (só data:image/)'; end if;
    if char_length(v_text) > 2800000 then raise exception 'vertx_board: imagem grande demais (máximo ~2 MB)'; end if;
  end if;
  if NEW.data ? 'x' then
    if (NEW.data ->> 'x') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'vertx_board: x inválido'; end if;
    v_num := (NEW.data ->> 'x')::numeric;
    if v_num < -100000 or v_num > 100000 then raise exception 'vertx_board: x fora da faixa'; end if;
  end if;
  if NEW.data ? 'y' then
    if (NEW.data ->> 'y') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'vertx_board: y inválido'; end if;
    v_num := (NEW.data ->> 'y')::numeric;
    if v_num < -100000 or v_num > 100000 then raise exception 'vertx_board: y fora da faixa'; end if;
  end if;
  if NEW.data ? 'w' then
    if (NEW.data ->> 'w') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'vertx_board: w inválido'; end if;
    v_num := (NEW.data ->> 'w')::numeric;
    if v_num < 0 or v_num > 10000 then raise exception 'vertx_board: w fora da faixa'; end if;
  end if;
  if NEW.data ? 'h' then
    if (NEW.data ->> 'h') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'vertx_board: h inválido'; end if;
    v_num := (NEW.data ->> 'h')::numeric;
    if v_num < 0 or v_num > 10000 then raise exception 'vertx_board: h fora da faixa'; end if;
  end if;
  if NEW.data ? 'fontSize' then
    if (NEW.data ->> 'fontSize') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'vertx_board: fontSize inválido'; end if;
    v_num := (NEW.data ->> 'fontSize')::numeric;
    if v_num < 8 or v_num > 96 then raise exception 'vertx_board: fontSize fora da faixa'; end if;
  end if;
  return NEW;
end;
$$ language plpgsql;

drop trigger if exists boards_validate on public.boards;
create trigger boards_validate
  before insert or update on public.boards
  for each row execute function public.vertx_board_validate();

drop trigger if exists board_elements_validate on public.board_elements;
create trigger board_elements_validate
  before insert or update on public.board_elements
  for each row execute function public.vertx_board_element_validate();

-- Tetos de quantidade (o upsert do app reenvia linhas que já existem:
-- por isso o trigger ignora a linha quando o id já está no banco).
create or replace function public.vertx_boards_cap()
returns trigger as $$
declare n int;
begin
  if exists (select 1 from public.boards where id = NEW.id) then return NEW; end if;
  select count(*) into n from public.boards where archived_at is null;
  if n >= 100 then raise exception 'vertx_board: limite de quadros atingido (máximo 100)'; end if;
  return NEW;
end;
$$ language plpgsql;

create or replace function public.vertx_board_elements_cap()
returns trigger as $$
declare n int;
begin
  if exists (select 1 from public.board_elements where board_id = NEW.board_id and element_id = NEW.element_id) then return NEW; end if;
  select count(*) into n from public.board_elements where board_id = NEW.board_id;
  if n >= 2000 then raise exception 'vertx_board: quadro cheio (máximo 2000 elementos)'; end if;
  return NEW;
end;
$$ language plpgsql;

drop trigger if exists boards_cap on public.boards;
create trigger boards_cap
  before insert on public.boards
  for each row execute function public.vertx_boards_cap();

drop trigger if exists board_elements_cap on public.board_elements;
create trigger board_elements_cap
  before insert on public.board_elements
  for each row execute function public.vertx_board_elements_cap();

-- Trava contra destruição em massa.
create or replace function public.vertx_board_elements_mass_delete_guard()
returns trigger as $$
declare n int;
begin
  select count(*) into n from old_rows;
  if n > 100 then raise exception 'vertx_board: exclusão em massa bloqueada (máximo 100 elementos por vez)'; end if;
  return null;
end;
$$ language plpgsql;

create or replace function public.vertx_boards_mass_archive_guard()
returns trigger as $$
declare n int;
begin
  select count(*) into n
    from new_rows n join old_rows o on o.id = n.id
   where o.archived_at is null and n.archived_at is not null;
  if n > 5 then raise exception 'vertx_board: arquivamento em massa bloqueado (máximo 5 quadros por vez)'; end if;
  return null;
end;
$$ language plpgsql;

drop trigger if exists board_elements_mass_delete_guard on public.board_elements;
create trigger board_elements_mass_delete_guard
  after delete on public.board_elements
  referencing old table as old_rows
  for each statement execute function public.vertx_board_elements_mass_delete_guard();

drop trigger if exists boards_mass_archive_guard on public.boards;
create trigger boards_mass_archive_guard
  after update on public.boards
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.vertx_boards_mass_archive_guard();

-- ---------------------------------------------------------------------------
-- Realtime: REPLICA IDENTITY FULL faz o DELETE chegar com a linha inteira,
-- para o outro navegador saber qual elemento remover.
-- ---------------------------------------------------------------------------
alter table public.boards replica identity full;
alter table public.board_elements replica identity full;

-- Entra na publicação do Realtime (só se ainda não estiver lá).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'boards'
  ) then
    alter publication supabase_realtime add table public.boards;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'board_elements'
  ) then
    alter publication supabase_realtime add table public.board_elements;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- RLS por operação (sem login, sem FOR ALL):
-- boards: SELECT/INSERT/UPDATE — SEM DELETE. Quadro "excluído" vira
-- arquivado (UPDATE archived_at) e some da lista, mas não é destruído.
-- board_elements: SELECT/INSERT/UPDATE/DELETE (apagar elemento é uso
-- normal), limitado a 100 linhas por instrução pelo trigger acima.
-- ---------------------------------------------------------------------------
-- TRADEOFF DE SEGURANÇA: este quadro é compartilhado só entre Caio e Bruno
-- e não tem login. As políticas abaixo deixam a chave anon ler/escrever
-- dentro dos limites (tetos + travas acima). A anon key é pública por
-- design, então NÃO confie nela como segredo: quem tiver o link do quadro
-- (ou a URL do Supabase) consegue ler e alterar os quadros. Para restringir
-- de verdade, seria preciso login (Supabase Auth) — fora deste schema.
-- ---------------------------------------------------------------------------
alter table public.boards enable row level security;
alter table public.board_elements enable row level security;

grant select, insert, update on public.boards to anon;
grant select, insert, update, delete on public.board_elements to anon;

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boards' and policyname = 'vertx_board_anon_all') then
    drop policy vertx_board_anon_all on public.boards;
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'board_elements' and policyname = 'vertx_board_anon_all') then
    drop policy vertx_board_anon_all on public.board_elements;
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boards' and policyname = 'vertx_board_anon_select') then
    create policy vertx_board_anon_select on public.boards for select to anon using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boards' and policyname = 'vertx_board_anon_insert') then
    create policy vertx_board_anon_insert on public.boards for insert to anon with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boards' and policyname = 'vertx_board_anon_update') then
    create policy vertx_board_anon_update on public.boards for update to anon using (true) with check (true);
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'board_elements' and policyname = 'vertx_board_anon_select') then
    create policy vertx_board_anon_select on public.board_elements for select to anon using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'board_elements' and policyname = 'vertx_board_anon_insert') then
    create policy vertx_board_anon_insert on public.board_elements for insert to anon with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'board_elements' and policyname = 'vertx_board_anon_update') then
    create policy vertx_board_anon_update on public.board_elements for update to anon using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'board_elements' and policyname = 'vertx_board_anon_delete') then
    create policy vertx_board_anon_delete on public.board_elements for delete to anon using (true);
  end if;
end $$;
