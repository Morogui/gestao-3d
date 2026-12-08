/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";

export const dynamic = "force-dynamic";

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Busca de venda pelo numero do pedido (ML ou Shopee): mostra o produto
// vendido, o SKU e a(s) placa(s) vinculada(s) — e o que realmente foi
// baixado do estoque. Pedido do Guilherme em 2026-12-08.
export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length < 6) return NextResponse.json({ pedidos: [] });

  const rows = (await sql`
    SELECT plataforma, pedido_id, data_criado, buyer_nickname, itens,
           total_amount, status, shipping_mode
    FROM pedidos_cache
    WHERE pedido_id ILIKE ${"%" + q + "%"}
    ORDER BY data_criado DESC
    LIMIT 10
  `) as any[];

  if (rows.length === 0) return NextResponse.json({ pedidos: [] });

  const placaRows = (await sql`
    SELECT
      p.id, p.numero, p.nome, p.tipo, p.papel, p.grupo_composto,
      p.sku_ou_kit, p.frases_correspondencia, p.pecas_por_placa, p.tempo_placa_horas, p.tier,
      p.descontinuada,
      COALESCE(e.quantidade_pecas, 0) AS estoque
    FROM placas p
    LEFT JOIN estoque_placas e ON e.placa_id = p.id
  `) as DbPlacaRow[];
  const placas = placaRows.map(toPlacaRow);
  const placaPorId = new Map<number, any>(placaRows.map((p: any) => [p.id, p]));

  const skuPlacaRows = (await sql`
    SELECT sku, placa_id, pecas_por_unidade FROM sku_placa
  `) as { sku: string; placa_id: number; pecas_por_unidade: string }[];
  const skuPlacaMap: SkuPlacaMap = new Map();
  for (const r of skuPlacaRows) {
    const chave = normalize(r.sku);
    const lista = skuPlacaMap.get(chave) ?? [];
    lista.push({ placaId: r.placa_id, pecasPorUnidade: Number(r.pecas_por_unidade) });
    skuPlacaMap.set(chave, lista);
  }

  const nomePlaca = (id: number) => {
    const p = placaPorId.get(id);
    return p ? `#${p.numero} ${p.nome}` : `placa ${id}`;
  };

  const pedidos = [];
  for (const row of rows) {
    const itens = (row.itens ?? []) as any[];
    const baixas = (await sql`
      SELECT placa_id, pecas FROM baixas_estoque_vendas
      WHERE plataforma = ${row.plataforma} AND pedido_id = ${String(row.pedido_id)}
    `) as { placa_id: number; pecas: number }[];

    const itensOut = itens.map((item) => {
      const pseudo: any = {
        id: row.pedido_id,
        dateCreated: row.data_criado,
        buyerNickname: "",
        items: [item],
        totalAmount: 0,
        status: row.status,
        shippingMode: row.shipping_mode,
        shippingStatus: "",
        plataforma: row.plataforma,
      };
      const baixa = resolverBaixaDoPedido(pseudo, placas, skuPlacaMap);
      let vinculo = "nenhum";
      if (item.itemId && skuPlacaMap.has(normalize(String(item.itemId)))) vinculo = "ID do anúncio";
      else if (item.hasCustomSku && skuPlacaMap.has(normalize(String(item.sku)))) vinculo = "SKU";
      else if (baixa.length > 0) vinculo = "texto do título";
      return {
        titulo: item.title,
        sku: item.hasCustomSku ? item.sku : null,
        itemId: item.itemId,
        quantidade: item.quantity,
        vinculo,
        placas: baixa.map((b) => ({ nome: nomePlaca(b.placaId), pecas: b.pecas })),
      };
    });

    pedidos.push({
      plataforma: row.plataforma,
      pedidoId: String(row.pedido_id),
      data: row.data_criado,
      status: row.status,
      envio: row.shipping_mode,
      total: Number(row.total_amount),
      itens: itensOut,
      baixasRegistradas: baixas.map((b) => ({ placa: nomePlaca(b.placa_id), pecas: b.pecas })),
    });
  }

  return NextResponse.json({ pedidos });
}
