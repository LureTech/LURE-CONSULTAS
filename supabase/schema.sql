-- Lure Consultas: histórico de consultas de CNPJ.
-- Só o servidor do app acessa (com a chave secreta). RLS ligado e sem políticas:
-- a chave pública (anon) não lê nem grava nada.

create table if not exists public.consultas (
  id          uuid primary key default gen_random_uuid(),
  cnpj        text not null check (cnpj ~ '^\d{14}$'),
  nome        text,
  data        timestamptz not null default now(),
  nivel       text check (nivel in ('ok', 'warn', 'bad')),
  modo        text,
  custo       numeric(10, 2) not null default 0,
  resultados  jsonb not null default '{}'::jsonb,
  criado_em   timestamptz not null default now(),
  unique (data, cnpj)
);

create index if not exists consultas_data_idx on public.consultas (data desc);
create index if not exists consultas_cnpj_idx on public.consultas (cnpj);

alter table public.consultas enable row level security;
revoke all on public.consultas from anon, authenticated;
