import { NextRequest, NextResponse } from "next/server";
import { getOrdersRangeML, getOrdersRangeShopee } from "@/lib/pedidos-cache";
import { pedidoFoiVendido, OrderSummary } from "@/lib/ml-orders";
import { todaySP, diasAtras, inicioDoMes } from "@/lib/date";
import { getCustoPorSku, getConfigPrecificacao, calcularMargemPedido } from "@/lib/margem";
import { getAdsInvestimentoRange } from "@/lib/ads-investimento";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Resumo de margem e ticket médio da aba Vendas (pedido do Guilherme em
// 2026-12-04): margem do período selecionado, dos últimos 7 dias e do mês,
// o mais próximo possível da margem real — usa a tarifa real do ML,
// o custo do produto por SKU (inclui SKU de variação) e DESCONTA o
// investimento real em Ads do período (lib/ads-investimento).

function diaSP(iso: string): string {
  return new Date(new Date(iso).getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

interface Janela {
  de: string;
  ate: string;
  pedidos: number;
  itens: number;
  faturamento: number;
  ticketMedio: number;
  margemAntesAds: number;
  ads: number;
  margemLiquida: number;
  margemPct: number;
  pedidosParciais: number;
}

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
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
  // Ads lançado no sistema é da Morolar (ML + Shopee); na conta Macan não há lançamento.
  const adsML = queroML && plataforma !== "ml_macan";
  const adsShopee = queroShopee;

  const [rm, rs, custoPorSku, config] = await Promise.all([
    queroML ? getOrdersRangeML(inicio, fim) : Promise.resolve(null),
    queroShopee ? getOrdersRangeShopee(inicio, fim) : Promise.resolve(null),
    getCustoPorSku(),
    getConfigPrecificacao(),
  ]);

  let orders: OrderSummary[] = [];
  if (rm && rm.connected && !rm.error) {
    orders = orders.concat(conta ? rm.orders.filter((o) => (o.conta ?? "morolar") === conta) : rm.orders);
  }
  if (rs && rs.connected && !rs.error) orders = orders.concat(rs.orders);

  const margens = orders
    .filter(pedidoFoiVendido)
    .map((o) => ({ dia: diaSP(o.dateCreated), m: calcularMargemPedido(o, custoPorSku, config) }));

  async function janela(ini: string, fimJ: string): Promise<Janela> {
    const sel = margens.filter((x) => x.dia >= ini && x.dia <= fimJ);
    const faturamento = sel.reduce((s, x) => s + x.m.order.totalAmount, 0);
    const itens = sel.reduce((s, x) => s + x.m.order.items.reduce((a, i) => a + i.quantity, 0), 0);
    const margemAntesAds = sel.reduce((s, x) => s + x.m.margemReal, 0);
    const adsR = await getAdsInvestimentoRange(ini, fimJ);
    const ads = (adsML ? adsR.ml : 0) + (adsShopee ? adsR.shopee : 0);
    const margemLiquida = margemAntesAds - ads;
    return {
      de: ini,
      ate: fimJ,
      pedidos: sel.length,
      itens,
      faturamento,
      ticketMedio: sel.length ? faturamento / sel.length : 0,
      margemAntesAds,
      ads,
      margemLiquida,
      margemPct: faturamento > 0 ? (margemLiquida / faturamento) * 100 : 0,
      pedidosParciais: sel.filter((x) => x.m.itensSemCusto.length > 0).length,
    };
  }

  const [periodo, semana, mes] = await Promise.all([
    janela(de, ate),
    janela(semanaIni, hoje),
    janela(mesIni, hoje),
  ]);
  return NextResponse.json({ plataforma, periodo, semana, mes });
}
