import { sql } from "@/lib/db";

// Aba Devolucoes (pedido do Guilherme em 2026-12-22): registra cada devolucao
// recebida, a acao tomada (volta ao estoque / descarte / retrabalho), a
// reclamacao aberta na plataforma e o custo real (reembolso, frete de volta,
// produto perdido, ressarcimento da plataforma).
// Volta ao estoque soma pecas em estoque_placas SEM descontar filamento
// (o produto ja foi impresso), diferente de ajustarEstoque().

export type PecaPlaca = { placaId: number; pecas: number };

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
  // 2026-12-22 (v2): varias placas por devolucao. A lista vem do SKU da venda
  // (sku_placa) x quantidade devolvida, e pode ser editada na tela.
  placas_estoque: PecaPlaca[];
  estoque_aplicado_json: PecaPlaca[];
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
  await sql`ALTER TABLE devolucoes ADD COLUMN IF NOT EXISTS placas_estoque JSONB NOT NULL DEFAULT '[]'::jsonb`;
  await sql`ALTER TABLE devolucoes ADD COLUMN IF NOT EXISTS estoque_aplicado_json JSONB NOT NULL DEFAULT '[]'::jsonb`;
  garantida = true;
}

// Limpa a lista vinda da tela: junta placas repetidas, descarta zero/invalido.
export function limparPlacas(v: unknown): PecaPlaca[] {
  if (!Array.isArray(v)) return [];
  const m = new Map<number, number>();
  for (const x of v as Record<string, unknown>[]) {
    const id = Number(x?.placaId);
    const q = Math.round(Number(x?.pecas));
    if (!Number.isInteger(id) || id <= 0 || !Number.isFinite(q) || q <= 0) continue;
    m.set(id, (m.get(id) ?? 0) + q);
  }
  return Array.from(m.entries()).map(([placaId, pecas]) => ({ placaId, pecas }));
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
  const quer = d.acao === "volta_estoque" ? limparPlacas(d.placas_estoque) : [];
  const ja = limparPlacas(d.estoque_aplicado_json);
  const delta = new Map<number, number>();
  for (const x of quer) delta.set(x.placaId, (delta.get(x.placaId) ?? 0) + x.pecas);
  for (const x of ja) delta.set(x.placaId, (delta.get(x.placaId) ?? 0) - x.pecas);
  let mexeu = false;
  for (const [placaId, dl] of Array.from(delta.entries())) {
    if (dl === 0) continue;
    await moverEstoque(placaId, dl);
    mexeu = true;
  }
  const total = quer.reduce((a, x) => a + x.pecas, 0);
  const unica = quer.length === 1 ? quer[0].placaId : null;
  if (!mexeu && JSON.stringify(quer) === JSON.stringify(ja)) return;
  await sql`
    UPDATE devolucoes
    SET estoque_aplicado_json = ${JSON.stringify(quer)}::jsonb,
        estoque_aplicado = ${total}, estoque_placa_aplicada = ${unica}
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
