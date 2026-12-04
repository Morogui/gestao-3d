import { NextRequest, NextResponse } from "next/server";
import { getOrdersRangeML, getOrdersRangeShopee } from "@/lib/pedidos-cache";
import { pedidoFoiVendido, OrderSummary } from "@/lib/ml-orders";
import { todaySP, diasAtras, inicioDoMes } from "@/lib/date";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Busca de SKU na aba Vendas (pedido do Guilherme em 2026-12-04):
// digita um SKU e vê quanto vendeu no período selecionado, nos últimos
// 7 dias e no mês. Usa o mesmo cache de pedidos (pedidos_cache) e o mesmo
// filtro de "venda de verdade" (pedidoFoiVendido) dos cards da tela.

function diaSP(iso: string): string {
  return new Date(new Date(iso).getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

interface Linha {
  sku: string;
  titulo: string;
  ml: { periodo: number; semana: number; mes: number };
  shopee: { periodo: number; semana: number; mes: number };
  pedidosPeriodo: number;
}

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const termo = (p.get("sku") || "").trim().toLowerCase();
  if (!termo) return NextResponse.json({ error: "Informe o SKU" }, { status: 400 });

  const hoje = todaySP();
  const de = p.get("de") || hoje;
  const ate = p.get("ate") || hoje;
  const plataforma = p.get("plataforma") || "todas";

  const semanaIni = diasAtras(hoje, 6);
  const mesIni = inicioDoMes(hoje);
  const inicio = [de, semanaIni, mesIni].sort()[0];
  const fim = [ate, hoje].sort().reverse()[0];

  const queroML = plataforma !== "shopee";
  const queroShopee = plataforma === "todas" || plataforma === "morolar" || plataforma === "shopee";
  const conta =
    plataforma === "ml_macan" ? "macanhome" : plataforma === "ml_morolar" || plataforma === "morolar" ? "morolar" : null;

  const [rm, rs] = await Promise.all([
    queroML ? getOrdersRangeML(inicio, fim) : Promise.resolve(null),
    queroShopee ? getOrdersRangeShopee(inicio, fim) : Promise.resolve(null),
  ]);

  let orders: OrderSummary[] = [];
  if (rm && rm.connected && !rm.error) {
    orders = orders.concat(conta ? rm.orders.filter((o) => (o.conta ?? "morolar") === conta) : rm.orders);
  }
  if (rs && rs.connected && !rs.error) orders = orders.concat(rs.orders);

  const linhas = new Map<string, Linha>();
  const pedidosPeriodoPorSku = new Map<string, Set<string>>();

  for (const o of orders) {
    if (!pedidoFoiVendido(o)) continue;
    const dia = diaSP(o.dateCreated);
    const noPeriodo = dia >= de && dia <= ate;
    const naSemana = dia >= semanaIni && dia <= hoje;
    const noMes = dia >= mesIni && dia <= hoje;
    for (const it of o.items) {
      const sku = ((it.hasCustomSku ? it.sku : it.sellerSku) || it.sku || "").trim();
      if (!sku) continue;
      if (!sku.toLowerCase().includes(termo) && !String(it.itemId || "").toLowerCase().includes(termo)) continue;
      const chave = sku;
      let l = linhas.get(chave);
      if (!l) {
        l = {
          sku,
          titulo: it.title,
          ml: { periodo: 0, semana: 0, mes: 0 },
          shopee: { periodo: 0, semana: 0, mes: 0 },
          pedidosPeriodo: 0,
        };
        linhas.set(chave, l);
      }
      const alvo = o.plataforma === "shopee" ? l.shopee : l.ml;
      if (noPeriodo) alvo.periodo += it.quantity;
      if (naSemana) alvo.semana += it.quantity;
      if (noMes) alvo.mes += it.quantity;
      if (noPeriodo) {
        const s = pedidosPeriodoPorSku.get(chave) ?? new Set<string>();
        s.add(o.plataforma + o.id);
        pedidosPeriodoPorSku.set(chave, s);
      }
    }
  }
  for (const [k, l] of linhas) l.pedidosPeriodo = pedidosPeriodoPorSku.get(k)?.size ?? 0;

  const resultado = Array.from(linhas.values()).sort(
    (a, b) => b.ml.periodo + b.shopee.periodo - (a.ml.periodo + a.shopee.periodo) || b.ml.mes + b.shopee.mes - (a.ml.mes + a.shopee.mes)
  );
  return NextResponse.json({ de, ate, plataforma, semanaIni, mesIni, resultado });
}
