import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { OrderSummary, pedidoFoiVendido } from "@/lib/ml-orders";
import { getOrdersRangeML, getOrdersRangeShopee } from "@/lib/pedidos-cache";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";
import { carregarPrazos } from "@/lib/prazos-despacho";
import { todaySP } from "@/lib/date";
import { mesclarSeAtivo } from "@/lib/upseller/pedidos";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DIAS = 30;

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Somente leitura. Lista os pedidos pagos e ainda nao despachados que
// compoem o "faltam Npc p/ despachar" de uma placa (aba Producao).
// GET /api/producao/pendentes-despacho?placaId=160
export async function GET(req: NextRequest) {
  try {
    return await handler(req);
  } catch (e) {
    console.error("[pendentes-despacho]", e);
    return NextResponse.json({ error: String((e as Error)?.message ?? e) }, { status: 500 });
  }
}

async function handler(req: NextRequest) {
  const placaId = Number(req.nextUrl.searchParams.get("placaId"));
  if (!placaId) {
    return NextResponse.json({ error: "placaId obrigatorio" }, { status: 400 });
  }

  const hoje = todaySP();
  const ini = new Date(`${hoje}T12:00:00-03:00`);
  ini.setDate(ini.getDate() - (DIAS - 1));
  const inicio = ini.toISOString().slice(0, 10);

  const [result, resultShopee] = await Promise.all([
    getOrdersRangeML(inicio, hoje),
    getOrdersRangeShopee(inicio, hoje),
  ]);
  if (!result.connected || result.error) {
    return NextResponse.json({ error: "ML indisponivel" }, { status: 502 });
  }
  const shopeeOrders: OrderSummary[] =
    resultShopee.connected && !resultShopee.error ? resultShopee.orders : [];
  const mesclado = await mesclarSeAtivo(
    [...result.orders, ...shopeeOrders],
    DIAS + 1
  );
  const pedidos: OrderSummary[] = mesclado.pedidos;

  const placaRows = (await sql`
    SELECT
      p.id, p.numero, p.nome, p.tipo, p.papel, p.grupo_composto,
      p.sku_ou_kit, p.frases_correspondencia, p.pecas_por_placa, p.tempo_placa_horas, p.tier,
      p.descontinuada,
      COALESCE(e.quantidade_pecas, 0) AS estoque
    FROM placas p
    LEFT JOIN estoque_placas e ON e.placa_id = p.id
    ORDER BY p.numero ASC
  `) as DbPlacaRow[];
  const placas = placaRows.map(toPlacaRow);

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

  let prazos = new Map<string, number>();
  try {
    prazos = await Promise.race([
      carregarPrazos(pedidos),
      new Promise<Map<string, number>>((res) => setTimeout(() => res(new Map()), 15000)),
    ]);
  } catch {
    // segue sem prazo
  }

  const lista: {
    pedidoId: string;
    plataforma: string;
    dataVenda: string;
    prazoEnvio: string | null;
    pecas: number;
    itens: string;
  }[] = [];

  for (const p of pedidos) {
    if (!pedidoFoiVendido(p)) continue;
    const st = String(p.shippingStatus ?? "").toLowerCase();
    if (st === "shipped" || st === "delivered") continue;
    const parte = resolverBaixaDoPedido(p, placas, skuPlacaMap).find(
      (x) => x.placaId === placaId
    );
    if (!parte || parte.pecas <= 0) continue;
    const prazoMs = prazos.get(`${p.plataforma}:${p.id}`);
    lista.push({
      pedidoId: String(p.id),
      plataforma: String(p.plataforma),
      dataVenda: new Date(p.dateCreated as unknown as string).toISOString(),
      prazoEnvio: prazoMs ? new Date(prazoMs).toISOString() : null,
      pecas: parte.pecas,
      itens: p.items.map((i) => `${i.quantity}x ${i.title}`).join(" | "),
    });
  }

  lista.sort((a, b) => {
    if (a.prazoEnvio && b.prazoEnvio) return a.prazoEnvio.localeCompare(b.prazoEnvio);
    if (a.prazoEnvio) return -1;
    if (b.prazoEnvio) return 1;
    return a.dataVenda.localeCompare(b.dataVenda);
  });

  return NextResponse.json({
    placaId,
    totalPecas: lista.reduce((s, x) => s + x.pecas, 0),
    pedidos: lista,
  });
}
