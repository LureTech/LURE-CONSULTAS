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

-- Quem fez cada consulta (e-mail da pessoa logada).
alter table public.consultas add column if not exists usuario text;

-- Equipe: pessoas que podem entrar no app. A senha fica só como hash (scrypt).
-- O administrador principal vem do .env e só ganha uma linha aqui se trocar a senha pelo app.
create table if not exists public.usuarios (
  email       text primary key check (email = lower(email)),
  nome        text,
  senha_hash  text not null,
  admin       boolean not null default false,
  criado_em   timestamptz not null default now()
);

alter table public.usuarios enable row level security;
revoke all on public.usuarios from anon, authenticated;

-- Saldo de créditos: o administrador informa o valor e cada consulta desconta o que foi cobrado.
create table if not exists public.config (
  chave          text primary key,
  valor          jsonb not null default '{}'::jsonb,
  atualizado_em  timestamptz not null default now()
);
alter table public.config enable row level security;
revoke all on public.config from anon, authenticated;

-- Desconta de forma atômica (duas consultas ao mesmo tempo não se atropelam).
create or replace function public.gastar_saldo(v numeric)
returns jsonb language sql security definer set search_path = public as $fn$
  update public.config
     set valor = jsonb_set(valor, '{valor}', to_jsonb(round(greatest(0, coalesce((valor->>'valor')::numeric, 0) - v), 2))),
         atualizado_em = now()
   where chave = 'saldo'
  returning valor;
$fn$;
revoke all on function public.gastar_saldo(numeric) from public, anon, authenticated;
grant execute on function public.gastar_saldo(numeric) to service_role;
