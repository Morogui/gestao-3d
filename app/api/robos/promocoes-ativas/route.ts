import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Promoções ATIVAS na plataforma (Mercado Livre), devolvidas pelo agente 12 depois de cada "Rodar agora".
// Protegida pela sessão (middleware), igual a /api/robos/agente-12.
// GET  -> último retrato completo (todos os itens) + data/hora + pedido que o gerou.
// POST -> { pedidoId?, itens: [...], nao_entrou?: [...] } substitui o retrato anterior por este (retrato completo, não incremental).
// nao_entrou: promoções/anúncios em que o agente NÃO entrou, cada um com { promocao_nome, promocao_tipo?, sku?, item_id?, titulo?, motivo }.

async function garantirTabela() {
  await sql`
    CREATE TABLE IF NOT EXISTS robo_promocoes_ativas (
      id BIGSERIAL PRIMARY KEY,
      snapshot_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      pedido_id INTEGER,
      origem TEXT NOT NULL DEFAULT 'agente-12',
      item_id TEXT,
      sku TEXT,
      titulo TEXT,
      variacao TEXT,
      promocao_id TEXT,
      promocao_nome TEXT,
      promocao_tipo TEXT,
      status TEXT,
      preco_cheio NUMERIC,
      preco_promo NUMERIC,
      margem NUMERIC,
      inicio TEXT,
      fim TEXT
    )
  `;
  await sql`ALTER TABLE robo_promocoes_ativas ADD COLUMN IF NOT EXISTS motivo TEXT`;
}

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const txt = (v: unknown, max = 300): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

export async function GET() {
  await garantirTabela();
  const itens = (await sql`
    SELECT item_id, sku, titulo, variacao, promocao_id, promocao_nome, promocao_tipo, status,
           preco_cheio, preco_promo, margem, inicio, fim, origem
    FROM robo_promocoes_ativas
    WHERE snapshot_em = (SELECT max(snapshot_em) FROM robo_promocoes_ativas)
      AND COALESCE(status, '') <> 'nao_entrou'
    ORDER BY promocao_nome NULLS LAST, titulo NULLS LAST, sku NULLS LAST
  `) as any[];
  const naoEntrou = (await sql`
    SELECT item_id, sku, titulo, variacao, promocao_id, promocao_nome, promocao_tipo, motivo, fim
    FROM robo_promocoes_ativas
    WHERE snapshot_em = (SELECT max(snapshot_em) FROM robo_promocoes_ativas) AND status = 'nao_entrou'
    ORDER BY promocao_nome NULLS LAST, motivo NULLS LAST, sku NULLS LAST
  `) as any[];
  const meta = (await sql`
    SELECT max(snapshot_em) AS atualizado_em, max(pedido_id) AS pedido_id FROM robo_promocoes_ativas
    WHERE snapshot_em = (SELECT max(snapshot_em) FROM robo_promocoes_ativas)
  `) as any[];
  return NextResponse.json({
    atualizadoEm: meta[0]?.atualizado_em ?? null,
    pedidoId: meta[0]?.pedido_id ?? null,
    total: itens.length,
    itens,
    naoEntrou,
  });
}

export async function POST(request: NextRequest) {
  await garantirTabela();
  const body = (await request.json().catch(() => null)) as {
    pedidoId?: number;
    origem?: string;
    itens?: Record<string, unknown>[];
    nao_entrou?: Record<string, unknown>[];
  } | null;
  if (!body || (!Array.isArray(body.itens) && !Array.isArray(body.nao_entrou))) {
    return NextResponse.json({ error: "itens (array) obrigatório" }, { status: 400 });
  }
  const itensIn = Array.isArray(body.itens) ? body.itens : [];
  const naoIn = Array.isArray(body.nao_entrou) ? body.nao_entrou : [];
  if (itensIn.length + naoIn.length > 5000) {
    return NextResponse.json({ error: "máximo de 5000 itens por retrato" }, { status: 400 });
  }
  const todos: Record<string, unknown>[] = [
    ...itensIn,
    ...naoIn.map((n): Record<string, unknown> => ({ ...n, status: "nao_entrou" })),
  ];
  const linhas = todos.map((i) => ({
    item_id: txt(i.item_id ?? i.mlb ?? i.itemId, 40),
    sku: txt(i.sku, 120),
    titulo: txt(i.titulo ?? i.title, 300),
    variacao: txt(i.variacao, 200),
    promocao_id: txt(i.promocao_id ?? i.promocaoId, 80),
    promocao_nome: txt(i.promocao_nome ?? i.promocao ?? i.promocaoNome, 200),
    promocao_tipo: txt(i.promocao_tipo ?? i.tipo ?? i.promocaoTipo, 80),
    status: txt(i.status, 40),
    preco_cheio: num(i.preco_cheio ?? i.precoCheio),
    preco_promo: num(i.preco_promo ?? i.precoPromo ?? i.preco),
    margem: num(i.margem),
    inicio: txt(i.inicio ?? i.promo_inicio, 40),
    fim: txt(i.fim ?? i.promo_fim, 40),
    motivo: txt(i.motivo ?? i.motivo_nao_entrou ?? i.porque, 400),
  }));
  const pedidoId = Number.isFinite(Number(body.pedidoId)) ? Number(body.pedidoId) : null;
  const origem = txt(body.origem, 40) ?? "agente-12";
  const agora = new Date().toISOString();

  // Retrato completo: insere o novo (mesmo snapshot_em) e só depois apaga os antigos.
  if (linhas.length > 0) {
    const json = JSON.stringify(linhas);
    await sql`
      INSERT INTO robo_promocoes_ativas
        (snapshot_em, pedido_id, origem, item_id, sku, titulo, variacao, promocao_id, promocao_nome,
         promocao_tipo, status, preco_cheio, preco_promo, margem, inicio, fim, motivo)
      SELECT ${agora}::timestamptz, ${pedidoId}, ${origem}, x.item_id, x.sku, x.titulo, x.variacao, x.promocao_id,
             x.promocao_nome, x.promocao_tipo, x.status, x.preco_cheio, x.preco_promo, x.margem, x.inicio, x.fim, x.motivo
      FROM jsonb_to_recordset(${json}::jsonb) AS x(
        item_id text, sku text, titulo text, variacao text, promocao_id text, promocao_nome text,
        promocao_tipo text, status text, preco_cheio numeric, preco_promo numeric, margem numeric,
        inicio text, fim text, motivo text
      )
    `;
  }
  await sql`DELETE FROM robo_promocoes_ativas WHERE snapshot_em < ${agora}::timestamptz`;
  return NextResponse.json({ ok: true, itens: itensIn.length, naoEntrou: naoIn.length, atualizadoEm: agora });
}
