import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";
import type { OrderSummary } from "@/lib/ml-orders";

export const dynamic = "force-dynamic";

type Linha = {
  plataforma: string;
  pedido_id: string;
  data_criado: string;
  total_amount: number | string | null;
  conta: string | null;
  itens: unknown;
};

// Mesma normalizacao usada em /api/estoque/sincronizar-vendas (chave do sku_placa).
function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Busca o pedido na base do 7x7 pelo numero, para preencher o formulario.
// Para cada item da venda devolve tambem as placas que ele consome por
// unidade (mesma regra da baixa por venda: item_id exato > SKU exato > texto).
export async function GET(req: NextRequest) {
  const numero = (req.nextUrl.searchParams.get("numero") || "").trim();
  if (numero.length < 5) return NextResponse.json({ achou: false });
  const rows = (await sql`
    SELECT plataforma, pedido_id, data_criado, total_amount, conta, itens
    FROM pedidos_cache WHERE pedido_id = ${numero} LIMIT 1
  `) as Linha[];
  const p = rows[0];
  if (!p) return NextResponse.json({ achou: false });

  const placaRows = (await sql`
    SELECT p.id, p.numero, p.nome, p.tipo, p.papel, p.grupo_composto, p.sku_ou_kit,
           p.frases_correspondencia, p.pecas_por_placa, p.tempo_placa_horas,
           p.tier, p.descontinuada, COALESCE(e.quantidade_pecas, 0) AS estoque
    FROM placas p LEFT JOIN estoque_placas e ON e.placa_id = p.id
  `) as DbPlacaRow[];
  const placas = placaRows.map(toPlacaRow);
  const nomePorId = new Map<number, string>(placaRows.map((r) => [r.id, String(r.nome)] as [number, string]));
  const skuPlacaRows = (await sql`
    SELECT sku, placa_id, pecas_por_unidade FROM sku_placa
  `) as { sku: string; placa_id: number; pecas_por_unidade: string }[];
  const skuPlacaMap: SkuPlacaMap = new Map();
  for (const row of skuPlacaRows) {
    const chave = normalize(row.sku);
    const lista = skuPlacaMap.get(chave) ?? [];
    lista.push({ placaId: row.placa_id, pecasPorUnidade: Number(row.pecas_por_unidade) });
    skuPlacaMap.set(chave, lista);
  }

  const brutos = Array.isArray(p.itens) ? (p.itens as Record<string, unknown>[]) : [];
  const itens = brutos.map((i) => {
    const titulo = String(i.title ?? i.titulo ?? i.name ?? i.nome ?? "");
    const sku = String(i.sku ?? i.seller_sku ?? i.sellerSku ?? "");
    const qtd = Number(i.quantity ?? i.qtd ?? 1) || 1;
    const itemId = String(i.itemId ?? i.item_id ?? "");
    const hasCustomSku = Boolean(i.hasCustomSku ?? i.has_custom_sku);
    // 1 unidade vendida -> quantas pecas de cada placa
    const umaUnidade = {
      items: [{ itemId, title: titulo, quantity: 1, sku, hasCustomSku }],
    } as unknown as OrderSummary;
    const baixas = resolverBaixaDoPedido(umaUnidade, placas, skuPlacaMap);
    return {
      titulo,
      sku,
      qtd,
      placas: baixas.map((b) => ({
        placaId: b.placaId,
        nome: nomePorId.get(b.placaId) ?? `Placa ${b.placaId}`,
        porUnidade: b.pecas,
      })),
    };
  });
  return NextResponse.json({
    achou: true,
    plataforma: p.plataforma,
    conta: p.conta,
    data: p.data_criado,
    total: Number(p.total_amount) || 0,
    itens,
  });
}
