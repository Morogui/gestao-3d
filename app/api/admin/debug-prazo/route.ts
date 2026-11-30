import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getOrdersRangeML, getOrdersRangeShopee } from "@/lib/pedidos-cache";
import { pedidoFoiVendido } from "@/lib/ml-orders";
import { statusIndicaDespachado } from "@/lib/demanda";
import { ML_API_BASE } from "@/lib/mercadolivre";
import { getValidMLAccessToken } from "@/lib/ml-auth";
import { getValidShopeeAccessToken } from "@/lib/shopee-auth";
import { signAuthenticatedRequest } from "@/lib/shopee";
import { todaySP } from "@/lib/date";
import { carregarPrazos, diagPrazos } from "@/lib/prazos-despacho";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// TEMPORARIA — diagnostico do prazo de despacho. Remover depois.
export async function GET() {
  const out: Record<string, unknown> = {};
  const hoje = todaySP();
  const d = new Date(`${hoje}T12:00:00-03:00`);
  d.setDate(d.getDate() - 29);
  const inicio = d.toISOString().slice(0, 10);

  try {
    const cont = (await sql`SELECT count(*)::int AS n, count(prazo)::int AS com_prazo FROM pedido_prazos`) as { n: number; com_prazo: number }[];
    out.tabela = cont[0];
  } catch (e) {
    out.tabela = "ERRO " + String(e);
  }

  const [ml, sp] = await Promise.all([
    getOrdersRangeML(inicio, hoje),
    getOrdersRangeShopee(inicio, hoje),
  ]);
  const todos = [
    ...(ml.connected && !ml.error ? ml.orders : []),
    ...(sp.connected && !sp.error ? sp.orders : []),
  ];
  const pend = todos.filter(
    (o) => pedidoFoiVendido(o) && !statusIndicaDespachado(o.shippingStatus)
  );
  out.pendentes = { total: pend.length, ml: pend.filter((o) => o.plataforma === "ml").length, shopee: pend.filter((o) => o.plataforma === "shopee").length };

  const pml = pend.find((o) => o.plataforma === "ml");
  if (pml) {
    const auth = await getValidMLAccessToken();
    out.mlAuth = !!auth;
    if (auth) {
      const headers = { Authorization: `Bearer ${auth.accessToken}` };
      const r1 = await fetch(`${ML_API_BASE}/orders/${pml.id}`, { headers, cache: "no-store" });
      out.mlOrderStatus = r1.status;
      const o = r1.ok ? await r1.json() : await r1.text();
      const shippingId = typeof o === "object" ? o?.shipping?.id : null;
      out.mlOrderId = pml.id;
      out.mlShippingId = shippingId;
      out.mlShippingObj = typeof o === "object" ? o?.shipping : o;
      if (shippingId) {
        const r2 = await fetch(`${ML_API_BASE}/shipments/${shippingId}`, { headers, cache: "no-store" });
        out.mlShipStatus = r2.status;
        const s = r2.ok ? await r2.json() : await r2.text();
        out.mlShipKeys = typeof s === "object" ? Object.keys(s) : null;
        out.mlShipSlice = typeof s === "object"
          ? {
              status: s.status,
              substatus: s.substatus,
              logistic_type: s.logistic_type,
              shipping_option: s.shipping_option,
              lead_time: s.lead_time,
              sla: s.sla,
            }
          : s;
        // tenta o endpoint de SLA
        const r3 = await fetch(`${ML_API_BASE}/shipments/${shippingId}/sla`, { headers, cache: "no-store" });
        out.mlSlaStatus = r3.status;
        out.mlSla = r3.ok ? await r3.json() : (await r3.text()).slice(0, 300);
      }
    }
  }

  const psp = pend.find((o) => o.plataforma === "shopee");
  if (psp) {
    const sessao = await getValidShopeeAccessToken();
    out.shopeeAuth = !!sessao;
    if (sessao) {
      const url = new URL(
        signAuthenticatedRequest("/api/v2/order/get_order_detail", sessao.accessToken, sessao.shopId)
      );
      url.searchParams.set("order_sn_list", String(psp.id));
      url.searchParams.set("response_optional_fields", "ship_by_date");
      const r = await fetch(url.toString(), { cache: "no-store" });
      out.shopeeStatus = r.status;
      const j = await r.json();
      out.shopeeOrderId = psp.id;
      out.shopeeResp = j;
    }
  }

  // Executa a rotina real e devolve o diagnostico dela.
  try {
    const t0 = Date.now();
    const mapa = await carregarPrazos(todos);
    out.carregarPrazos = {
      ms: Date.now() - t0,
      tamanhoMapa: mapa.size,
      amostra: [...mapa.entries()].slice(0, 4).map(([k, v]) => k.slice(0, 4) + " " + new Date(v).toISOString()),
      diag: diagPrazos,
    };
    const cont2 = (await sql`SELECT count(*)::int AS n, count(prazo)::int AS com_prazo FROM pedido_prazos`) as { n: number; com_prazo: number }[];
    out.tabelaDepois = cont2[0];
  } catch (e) {
    out.carregarPrazosErro = String(e).slice(0, 300);
  }

  return NextResponse.json(out);
}
