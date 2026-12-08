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
  updated_by text
);

create table if not exists public.board_elements (
  board_id   text        not null references public.boards(id) on delete cascade,
  element_id text        not null,
  data       jsonb       not null,
  ord        integer     not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (board_id, element_id)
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
-- RLS permissivo para anon (qualquer pessoa com o link lê e escreve)
-- ---------------------------------------------------------------------------
-- TRADEOFF DE SEGURANÇA: este quadro é compartilhado só entre Caio e Bruno
-- e não tem login. A política abaixo deixa a chave anon ler/escrever tudo.
-- A anon key é pública por design, então NÃO confie nela como segredo:
-- quem tiver o link do quadro (ou a URL do Supabase) consegue ler e
-- alterar os quadros. Para restringir depois, veja o README.md
-- ("Como restringir o acesso depois").
-- ---------------------------------------------------------------------------
alter table public.boards enable row level security;
alter table public.board_elements enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'boards'
      and policyname = 'vertx_board_anon_all'
  ) then
    create policy vertx_board_anon_all on public.boards
      for all to anon using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'board_elements'
      and policyname = 'vertx_board_anon_all'
  ) then
    create policy vertx_board_anon_all on public.board_elements
      for all to anon using (true) with check (true);
  end if;
end $$;
