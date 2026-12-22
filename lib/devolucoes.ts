import { sql } from "@/lib/db";

// Aba Devolucoes (pedido do Guilherme em 2026-12-22): registra cada devolucao
// recebida, a acao tomada (volta ao estoque / descarte / retrabalho), a
// reclamacao aberta na plataforma e o custo real (reembolso, frete de volta,
// produto perdido, ressarcimento da plataforma).
// Volta ao estoque soma pecas em estoque_placas SEM descontar filamento
// (o produto ja foi impresso), diferente de ajustarEstoque().

export type Devolucao = {
  id: number;
  criado_em: string;
  data_recebimento: string;
  plataforma: string;
  conta: string | null;
  pedido_id: string | null;
  sku: string | null;
  produto: string | null;
  qtd: number;
  motivo: string | null;
  estado: string | null;
  acao: string;
  placa_id: number | null;
  pecas_estoque: number;
  estoque_aplicado: number;
  estoque_placa_aplicada: number | null;
  reclamacao: string;
  reclamacao_numero: string | null;
  reembolso: number;
  frete_devolucao: number;
  produto_perdido: number;
  ressarcimento: number;
  valor_pedido: number;
  observacao: string | null;
};

let garantida = false;

export async function garantirTabelaDevolucoes() {
  if (garantida) return;
  await sql`
    CREATE TABLE IF NOT EXISTS devolucoes (
      id SERIAL PRIMARY KEY,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      data_recebimento DATE NOT NULL DEFAULT CURRENT_DATE,
      plataforma TEXT NOT NULL,
      conta TEXT,
      pedido_id TEXT,
      sku TEXT,
      produto TEXT,
      qtd INT NOT NULL DEFAULT 1,
      motivo TEXT,
      estado TEXT,
      acao TEXT NOT NULL DEFAULT 'aguardando',
      placa_id INT,
      pecas_estoque INT NOT NULL DEFAULT 0,
      estoque_aplicado INT NOT NULL DEFAULT 0,
      estoque_placa_aplicada INT,
      reclamacao TEXT NOT NULL DEFAULT 'nenhuma',
      reclamacao_numero TEXT,
      reembolso NUMERIC(12,2) NOT NULL DEFAULT 0,
      frete_devolucao NUMERIC(12,2) NOT NULL DEFAULT 0,
      produto_perdido NUMERIC(12,2) NOT NULL DEFAULT 0,
      ressarcimento NUMERIC(12,2) NOT NULL DEFAULT 0,
      valor_pedido NUMERIC(12,2) NOT NULL DEFAULT 0,
      observacao TEXT
    )
  `;
  garantida = true;
}

async function moverEstoque(placaId: number, delta: number) {
  const rows = (await sql`
    INSERT INTO estoque_placas (placa_id, quantidade_pecas, atualizado_em)
    VALUES (${placaId}, GREATEST(0, ${delta}), now())
    ON CONFLICT (placa_id) DO UPDATE
      SET quantidade_pecas = GREATEST(0, estoque_placas.quantidade_pecas + ${delta}),
          atualizado_em = now()
    RETURNING quantidade_pecas
  `) as { quantidade_pecas: number }[];
  await sql`
    INSERT INTO ajustes_manuais_estoque (placa_id, delta, resultante)
    VALUES (${placaId}, ${delta}, ${rows[0].quantidade_pecas})
  `;
}

// Deixa o estoque coerente com a linha: desfaz o que ja foi aplicado antes e
// aplica de novo se a acao for "volta_estoque". Idempotente.
export async function sincronizarEstoqueDevolucao(id: number) {
  const rows = (await sql`SELECT * FROM devolucoes WHERE id = ${id}`) as Devolucao[];
  const d = rows[0];
  if (!d) return;
  const querPlaca = d.acao === "volta_estoque" && d.placa_id && d.pecas_estoque > 0 ? d.placa_id : null;
  const querQtd = querPlaca ? d.pecas_estoque : 0;
  const jaPlaca = d.estoque_placa_aplicada;
  const jaQtd = d.estoque_aplicado;
  if (jaPlaca === querPlaca && jaQtd === querQtd) return;
  if (jaPlaca && jaQtd > 0) await moverEstoque(jaPlaca, -jaQtd);
  if (querPlaca) await moverEstoque(querPlaca, querQtd);
  await sql`
    UPDATE devolucoes
    SET estoque_aplicado = ${querQtd}, estoque_placa_aplicada = ${querPlaca}
    WHERE id = ${id}
  `;
}

export const PLATAFORMAS = ["ml", "shopee", "tiktok"];
export const ACOES = ["aguardando", "volta_estoque", "descarte", "retrabalho"];
export const RECLAMACOES = ["nenhuma", "aberta", "ganha", "perdida", "encerrada"];

export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

export function texto(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}
