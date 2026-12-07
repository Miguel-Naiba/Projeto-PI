begin;

create table if not exists public.paradas_piso_tatil (
  stop_id text primary key,
  stop_name text not null,
  lat double precision not null,
  lon double precision not null,
  bairro text,
  endereco_origem text,
  piso text,
  fonte text not null default 'eptc',
  match_distancia_m double precision,
  atualizado_em timestamptz not null default now()
);
create index if not exists idx_piso_tatil_lat_lon on public.paradas_piso_tatil (lat, lon);

create table if not exists public.botoeiras_sonoras (
  id text primary key,
  local text not null,
  lat double precision not null,
  lon double precision not null,
  data_implantacao date,
  n_botoeiras integer default 0,
  n_travessias integer default 0,
  fonte text not null default 'eptc',
  precisao text,
  atualizado_em timestamptz not null default now()
);
create index if not exists idx_botoeiras_lat_lon on public.botoeiras_sonoras (lat, lon);

create table if not exists public.obras_smoi (
  id text primary key,
  nome text not null,
  endereco text,
  bairro text,
  lat double precision not null,
  lon double precision not null,
  precisao text,
  fonte text not null default 'smoi',
  atualizado_em timestamptz not null default now()
);
create index if not exists idx_obras_lat_lon on public.obras_smoi (lat, lon);


alter table public.paradas_piso_tatil enable row level security;
alter table public.botoeiras_sonoras enable row level security;
alter table public.obras_smoi enable row level security;

-- drop + create (não "create policy if not exists" — Postgres não tem essa
-- variante) pra esse arquivo poder ser rodado de novo com segurança num
-- projeto onde as tabelas/policies já existem, sem erro 42710 "already
-- exists" interrompendo o resto do script no meio.
drop policy if exists "leitura publica" on public.paradas_piso_tatil;
create policy "leitura publica" on public.paradas_piso_tatil for select using (true);
drop policy if exists "leitura publica" on public.botoeiras_sonoras;
create policy "leitura publica" on public.botoeiras_sonoras for select using (true);
drop policy if exists "leitura publica" on public.obras_smoi;
create policy "leitura publica" on public.obras_smoi for select using (true);

-- Reportes da comunidade: obra em andamento, botoeira quebrada/mal
-- funcionando, ou rua obstruída. Diferente das tabelas acima (dados
-- oficiais sincronizados por script), esta é alimentada pelas próprias
-- pessoas usando o app, então precisa de auth de verdade — cada linha
-- pertence a quem criou.
create table if not exists public.reportes (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('obra', 'botoeira', 'parada_tatil', 'botoeira_quebrada', 'rua_obstruida')),
  lat double precision not null,
  lon double precision not null,
  descricao text not null default '',
  usuario_id uuid not null references auth.users (id) on delete cascade,
  usuario_nome text not null default 'Alguém',
  criado_em timestamptz not null default now()
);
create index if not exists idx_reportes_lat_lon on public.reportes (lat, lon);
create index if not exists idx_reportes_criado_em on public.reportes (criado_em desc);

alter table public.reportes enable row level security;

-- Leitura pública — é assim que um reporte "alerta outros usuários": todo
-- mundo vê, inclusive quem não tem conta.
drop policy if exists "leitura publica" on public.reportes;
create policy "leitura publica" on public.reportes for select using (true);

-- Só quem tem conta cria, e só em nome de si mesmo (não dá pra criar um
-- reporte assinado por outra pessoa).
drop policy if exists "criar autenticado" on public.reportes;
create policy "criar autenticado" on public.reportes for insert
  with check (auth.uid() = usuario_id);

-- Só quem criou apaga o próprio reporte (ex.: reportou por engano).
drop policy if exists "apagar proprio reporte" on public.reportes;
create policy "apagar proprio reporte" on public.reportes for delete
  using (auth.uid() = usuario_id);

-- Campos adicionados depois da primeira versão da tabela — ALTER, não
-- CREATE, porque a tabela pode já existir num projeto Supabase real (rule
-- 162: nunca destrutivo, sempre aditivo quando a tabela já está em uso).
alter table public.reportes add column if not exists problema text;
alter table public.reportes add column if not exists ponto_id text;
alter table public.reportes add column if not exists ponto_nome text;
alter table public.reportes add column if not exists ponto_fonte text;
alter table public.reportes add column if not exists rota_ativa boolean;
alter table public.reportes add column if not exists distancia_da_rota_m double precision;
alter table public.reportes add column if not exists status text not null default 'pendente'
  check (status in ('pendente', 'validado', 'rejeitado'));

-- Fase 3 (checklist mestre, item 16 — "falta crítica"): o frontend passou a
-- enviar as 3 categorias oficiais de Reportar (parada_tatil / botoeira /
-- obra) em vez das antigas (obra / botoeira_quebrada / rua_obstruida). Num
-- projeto Supabase onde a tabela `reportes` já existe com a CHECK antiga,
-- o CREATE TABLE IF NOT EXISTS acima não re-executa — é este ALTER que
-- corrige a constraint, de forma aditiva: superconjunto dos valores
-- antigos e novos, nada apagado, nada inventado. 'botoeira_quebrada' e
-- 'rua_obstruida' continuam válidos pras linhas antigas (histórico
-- preservado); a partir desta fase a aplicação só envia os 3 valores
-- novos, então nenhum registro novo vai usar os antigos.
alter table public.reportes drop constraint if exists reportes_tipo_check;
alter table public.reportes add constraint reportes_tipo_check
  check (tipo in ('obra', 'botoeira', 'parada_tatil', 'botoeira_quebrada', 'rua_obstruida'));

-- Opcional — NÃO executado automaticamente aqui, só documentado: depois de
-- revisar manualmente, 'botoeira_quebrada' pode ser normalizado para
-- 'botoeira' (mesmo fenômeno, nome diferente). 'rua_obstruida' não tem
-- equivalente entre as 3 categorias atuais — decidir o que fazer com esses
-- reportes antigos (manter como estão, ou criar uma 4ª categoria de novo)
-- é uma decisão de produto, não algo para inventar sozinho:
-- update public.reportes set tipo = 'botoeira' where tipo = 'botoeira_quebrada';

drop policy if exists "leitura publica" on public.reportes;
revoke all privileges on public.paradas_piso_tatil, public.botoeiras_sonoras, public.obras_smoi
  from public, anon, authenticated;
grant select on public.paradas_piso_tatil, public.botoeiras_sonoras, public.obras_smoi
  to anon, authenticated;

drop policy if exists "ler meus reportes" on public.reportes;
create policy "ler meus reportes" on public.reportes for select to authenticated
  using (auth.uid() = usuario_id);

revoke all privileges on public.reportes from public, anon, authenticated;
grant select, delete on public.reportes to authenticated;
grant insert (tipo, problema, lat, lon, descricao, ponto_id, ponto_nome, ponto_fonte,
  rota_ativa, distancia_da_rota_m, usuario_id, usuario_nome)
  on public.reportes to authenticated;

alter table public.reportes drop constraint if exists reportes_entrada_valida;
alter table public.reportes add constraint reportes_entrada_valida check (
  lat between -90 and 90 and lon between -180 and 180
  and char_length(descricao) <= 300 and char_length(usuario_nome) <= 512
  and char_length(problema) <= 512 and char_length(ponto_id) <= 512
  and char_length(ponto_nome) <= 2048 and char_length(ponto_fonte) <= 512
  and distancia_da_rota_m between 0 and 40075000
) not valid;

create or replace function public.alertas_comunitarios()
returns table (id uuid, tipo text, problema text, lat double precision, lon double precision,
  descricao text, ponto_id text, ponto_nome text, ponto_fonte text, usuario_nome text,
  criado_em timestamptz, status text)
language sql stable security definer set search_path = ''
as $$
  select r.id, r.tipo, r.problema, r.lat, r.lon, r.descricao, r.ponto_id, r.ponto_nome,
    r.ponto_fonte, case when r.usuario_nome like '%@%' then 'Alguém' else r.usuario_nome end,
    r.criado_em, r.status
  from public.reportes as r
  where r.criado_em >= now() - interval '72 hours' and r.status <> 'rejeitado'
  order by r.criado_em desc, r.id limit 300
$$;
revoke all on function public.alertas_comunitarios() from public;
grant execute on function public.alertas_comunitarios() to anon, authenticated;

create or replace function public.sincronizar_camadas(carga jsonb)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if jsonb_array_length(carga -> 'paradas_piso_tatil') is null or jsonb_array_length(carga -> 'paradas_piso_tatil') = 0 then
    raise exception 'Camada obrigatória ausente ou vazia: paradas_piso_tatil';
  end if;
  insert into public.paradas_piso_tatil (stop_id, stop_name, lat, lon, bairro, endereco_origem, piso, fonte, match_distancia_m)
    select stop_id, stop_name, lat, lon, bairro, endereco_origem, piso, fonte, match_distancia_m
    from jsonb_populate_recordset(null::public.paradas_piso_tatil, carga -> 'paradas_piso_tatil')
    on conflict (stop_id) do update set
      stop_name = excluded.stop_name,
      lat = excluded.lat,
      lon = excluded.lon,
      bairro = excluded.bairro,
      endereco_origem = excluded.endereco_origem,
      piso = excluded.piso,
      fonte = excluded.fonte,
      match_distancia_m = excluded.match_distancia_m,
      atualizado_em = now();
  if jsonb_array_length(carga -> 'botoeiras_sonoras') is null or jsonb_array_length(carga -> 'botoeiras_sonoras') = 0 then
    raise exception 'Camada obrigatória ausente ou vazia: botoeiras_sonoras';
  end if;
  insert into public.botoeiras_sonoras (id, local, lat, lon, data_implantacao, n_botoeiras, n_travessias, fonte, precisao)
    select id, local, lat, lon, data_implantacao, n_botoeiras, n_travessias, fonte, precisao
    from jsonb_populate_recordset(null::public.botoeiras_sonoras, carga -> 'botoeiras_sonoras')
    on conflict (id) do update set
      local = excluded.local,
      lat = excluded.lat,
      lon = excluded.lon,
      data_implantacao = excluded.data_implantacao,
      n_botoeiras = excluded.n_botoeiras,
      n_travessias = excluded.n_travessias,
      fonte = excluded.fonte,
      precisao = excluded.precisao,
      atualizado_em = now();
  if jsonb_array_length(carga -> 'obras_smoi') is null or jsonb_array_length(carga -> 'obras_smoi') = 0 then
    raise exception 'Camada obrigatória ausente ou vazia: obras_smoi';
  end if;
  insert into public.obras_smoi (id, nome, endereco, bairro, lat, lon, precisao, fonte)
    select id, nome, endereco, bairro, lat, lon, precisao, fonte
    from jsonb_populate_recordset(null::public.obras_smoi, carga -> 'obras_smoi')
    on conflict (id) do update set
      nome = excluded.nome,
      endereco = excluded.endereco,
      bairro = excluded.bairro,
      lat = excluded.lat,
      lon = excluded.lon,
      precisao = excluded.precisao,
      fonte = excluded.fonte,
      atualizado_em = now();
end;
$$;
revoke all on function public.sincronizar_camadas(jsonb) from public, anon, authenticated;
grant execute on function public.sincronizar_camadas(jsonb) to service_role;

commit;
