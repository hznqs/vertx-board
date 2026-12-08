-- ============================================================================
-- VertX Board — migração 002: endurecimento de segurança (SEM login)
-- ----------------------------------------------------------------------------
-- Rodar no SQL Editor do Supabase DEPOIS do schema.sql. É idempotente
-- (pode rodar de novo sem medo: não duplica colunas, constraints,
-- triggers nem políticas).
--
-- O que endurece, sem pedir login, conta, senha ou PIN:
--  1. Exclusão suave de quadros: coluna archived_at; o app arquiva com
--     UPDATE em vez de DELETE, e o RLS não permite mais DELETE em boards.
--     Um quadro "excluído" some da lista, mas continua no banco e pode
--     ser recuperado (UPDATE archived_at = NULL).
--  2. RLS: a política única FOR ALL vira políticas separadas por operação.
--     boards: SELECT/INSERT/UPDATE (sem DELETE). board_elements:
--     SELECT/INSERT/UPDATE/DELETE (apagar elemento é uso normal).
--  3. Limites (CHECK + triggers): no máximo 100 quadros, 2000 elementos
--     por quadro, 4 MB por elemento, 200 KB de versões por quadro,
--     textos com tamanho máximo, tipos válidos e faixas numéricas.
--  4. Trava contra destruição em massa: DELETE de mais de 100 elementos
--     ou arquivamento de mais de 5 quadros numa só instrução é rejeitado.
--
-- HONESTIDADE: sem login, qualquer pessoa com o link do quadro (ou com a
-- URL + anon key) continua podendo ler e editar os quadros. Isso aqui é
-- fricção + limite de dano (ninguém apaga tudo de uma vez, ninguém enche
-- o banco de lixo gigante), NÃO é controle de acesso. Controle de acesso
-- de verdade exigiria login (Supabase Auth) — fora do escopo desta migração.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Exclusão suave
-- ---------------------------------------------------------------------------
alter table public.boards add column if not exists archived_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. CHECKs (comprimentos e faixas — funções imutáveis, válidas em CHECK)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'boards_name_len') then
    alter table public.boards add constraint boards_name_len check (char_length(name) <= 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'boards_space_len') then
    alter table public.boards add constraint boards_space_len check (char_length(space) <= 40);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'boards_note_len') then
    alter table public.boards add constraint boards_note_len check (char_length(note) <= 5000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'boards_scale_range') then
    alter table public.boards add constraint boards_scale_range check (scale >= 0.1 and scale <= 4);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'boards_pan_range') then
    alter table public.boards add constraint boards_pan_range check (pan_x >= -100000 and pan_x <= 100000 and pan_y >= -100000 and pan_y <= 100000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'board_elements_id_len') then
    alter table public.board_elements add constraint board_elements_id_len check (char_length(element_id) <= 64);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Validação de conteúdo (triggers — aqui pode usar pg_column_size e
--    checar o JSON, coisa que CHECK não permite)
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
  -- números: x/y ±100000, w/h 0..10000, fonte 8..96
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

-- ---------------------------------------------------------------------------
-- 4. Tetos de quantidade (o upsert do app reenvia linhas que já existem:
--    por isso o trigger ignora a linha quando o id já está no banco)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 5. Trava contra destruição em massa (um DELETE/UPDATE só pode afetar
--    poucas linhas por instrução; apagar elemento é uso normal, apagar
--    tudo de uma vez não é)
-- ---------------------------------------------------------------------------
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
-- 6. RLS: políticas separadas por operação (a antiga FOR ALL some).
--    boards: SEM DELETE — quadro só sai via UPDATE archived_at.
--    board_elements: DELETE permitido (apagar elemento é uso normal),
--    limitado a 100 linhas por instrução pelo trigger acima.
-- ---------------------------------------------------------------------------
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
