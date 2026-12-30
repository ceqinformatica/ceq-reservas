-- =====================================================================
-- Migración: encuestas propias — 30/12/2026
-- =====================================================================
-- Crea la tabla de las respuestas. Las preguntas se escriben desde el panel (admin supremo) y se
-- guardan en la tabla configuracion (clave encuestas). Las respuestas son anónimas: no se guarda
-- nombre, correo, IP, huella ni número de reserva. Los textos libres se borran a los 6 meses.
-- Mismo esquema de seguridad que el resto: RLS sin políticas, solo el servidor accede.
--
-- El servidor funciona igual sin esta tabla (solo no se pueden activar encuestas), así que se
-- puede aplicar antes o después de subirlo.
--
-- Cómo aplicarla: Supabase > SQL Editor > pegar y ejecutar. Se puede correr más de una vez.
-- =====================================================================

create table if not exists public.encuesta_respuestas (
  id          bigint generated always as identity primary key,
  encuesta_id text not null,
  envio       uuid not null unique,  -- lo genera la página: reintentar o completar no duplica
  lugar       text not null,
  respuestas  jsonb not null default '{}'::jsonb,
  textos      jsonb not null default '{}'::jsonb,  -- texto libre aparte: se borra a los 6 meses
  creado_en   timestamptz not null default now(),
  constraint encuesta_respuestas_lugar_valido check (lugar in ('reserva', 'cancelar', 'pagina'))
);

create index if not exists idx_encuesta_respuestas_encuesta on public.encuesta_respuestas (encuesta_id, creado_en);

alter table public.encuesta_respuestas enable row level security;

-- Sin permisos para los roles públicos (como migracion-permisos.sql; en una base de prueba sin
-- esos roles no hace nada)
do $$
declare
  rol text;
begin
  foreach rol in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = rol) then
      execute format('revoke all on table public.encuesta_respuestas from %I', rol);
      execute format('revoke all on sequence public.encuesta_respuestas_id_seq from %I', rol);
    end if;
  end loop;
end $$;
