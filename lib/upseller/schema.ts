import { sql } from "@/lib/db";

// UpSeller -> 7x7 (2026-12-15). O robo le os pedidos de dentro do UpSeller
// (todas as contas: MOROLAR, Macan Home...) de 2 em 2 horas e manda para ca.
// Em modo "paralelo" nada disso mexe no estoque: so serve de conferencia
// contra o que a API ja baixou. Modo "ativo" fica para depois da semana de
// testes.

let pronto = false;

export async function ensureUpsellerTables() {
  if (pronto) return;
  await sql`
    CREATE TABLE IF NOT EXISTS upseller_pedidos (
      plataforma text NOT NULL,
      pedido_id text NOT NULL,
      conta text,
      up_numero text,
      estado text,
      anulado boolean NOT NULL DEFAULT false,
      etiqueta boolean NOT NULL DEFAULT false,
      eh_full boolean NOT NULL DEFAULT false,
      envio text,
      criado_em timestamptz,
      pago_em timestamptz,
      enviado_em timestamptz,
      itens jsonb NOT NULL DEFAULT '[]'::jsonb,
      leitura_id integer,
      primeira_leitura timestamptz NOT NULL DEFAULT now(),
      ultima_leitura timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (plataforma, pedido_id)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS upseller_pedidos_pago_idx ON upseller_pedidos (pago_em DESC)`;
  await sql`
    CREATE TABLE IF NOT EXISTS upseller_leituras (
      id serial PRIMARY KEY,
      iniciado_em timestamptz NOT NULL DEFAULT now(),
      concluido_em timestamptz,
      origem text,
      pedidos integer NOT NULL DEFAULT 0,
      novos integer NOT NULL DEFAULT 0,
      atualizados integer NOT NULL DEFAULT 0,
      abas jsonb,
      erro text
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS upseller_config (
      chave text PRIMARY KEY,
      valor text NOT NULL,
      atualizado_em timestamptz NOT NULL DEFAULT now()
    )
  `;
  await sql`
    INSERT INTO upseller_config (chave, valor) VALUES ('modo', 'paralelo')
    ON CONFLICT (chave) DO NOTHING
  `;
  pronto = true;
}
