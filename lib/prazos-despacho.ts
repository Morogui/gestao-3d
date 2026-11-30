// Prazo (data limite) de despacho de cada pedido pendente — pedido do
// Guilherme em 2026-11-30: "na ordem de produção, colocar como prioridade
// os pedidos que têm envio com data mais próxima, assim conseguimos
// organizar melhor caso falte produto".
//
// ML: o prazo vem do envio (/shipments/{id} → shipping_option
// .estimated_handling_limit.date; em envios agendados/Flex pode vir em
// estimated_schedule_limit). Shopee: campo ship_by_date (epoch, segundos)
// do get_order_detail.
//
// Em vez de mexer no formato de OrderSummary/pedidos_cache (usado por
// Vendas, Estoque, Margem...), o prazo fica numa tabela própria
// (pedido_prazos) e só é buscado pros pedidos que contam como "pendente
// de despacho". Pedido já buscado só é consultado de novo depois de
// REFRESH_HORAS (a ML pode adiar o prazo — "Buffering").
//
// Tudo aqui é "best effort": qualquer falha devolve o que já existe no
// banco e NUNCA derruba o cálculo de demanda (quem chama faz try/catch).
import { sql } from "./db";
import { OrderSummary, pedidoFoiVendido } from "./ml-orders";
import { statusIndicaDespachado } from "./demanda";
import { ML_API_BASE } from "./mercadolivre";
import { getValidMLAccessToken } from "./ml-auth";
import { getValidShopeeAccessToken } from "./shopee-auth";
import { signAuthenticatedRequest } from "./shopee";

const REFRESH_HORAS = 3;
const MAX_BUSCAS_POR_CHAMADA = 60;
const CONCORRENCIA = 10;

// Diagnostico da ultima execucao (lido pela rota temporaria de debug).
export const diagPrazos: {
  pendentes: number;
  faltando: number;
  lote: number;
  novos: number;
  novosComPrazo: number;
  erros: string[];
} = { pendentes: 0, faltando: 0, lote: 0, novos: 0, novosComPrazo: 0, erros: [] };

export function chavePrazo(plataforma: string, id: string | number): string {
  return `${plataforma}:${id}`;
}

async function garantirTabela() {
  await sql`
    CREATE TABLE IF NOT EXISTS pedido_prazos (
      plataforma TEXT NOT NULL,
      pedido_id TEXT NOT NULL,
      prazo TIMESTAMPTZ,
      buscado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (plataforma, pedido_id)
    )
  `;
}

// Procura, em qualquer nível do JSON do envio, um campo de "limite" com
// .date — tolerante a variações de formato da API da ML.
function acharPrazoML(obj: unknown, profundidade = 0): string | null {
  if (!obj || typeof obj !== "object" || profundidade > 5) return null;
  const o = obj as Record<string, unknown>;
  const preferidas = ["estimated_handling_limit", "estimated_schedule_limit", "handling_limit"];
  for (const k of preferidas) {
    const v = o[k] as { date?: unknown } | undefined;
    if (v && typeof v === "object" && typeof v.date === "string") return v.date;
  }
  for (const v of Object.values(o)) {
    const r = acharPrazoML(v, profundidade + 1);
    if (r) return r;
  }
  return null;
}

async function prazoML(
  pedidoId: string,
  accessToken: string
): Promise<string | null> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const ordResp = await fetch(`${ML_API_BASE}/orders/${pedidoId}`, { headers, cache: "no-store" });
  if (!ordResp.ok) return null;
  const ord = await ordResp.json();
  const shippingId = ord?.shipping?.id;
  if (!shippingId) return null;
  // 1) SLA do envio — é onde a ML informa a data limite real de despacho
  // (expected_date), inclusive nos envios "buffered"/adiados em que
  // estimated_handling_limit vem null.
  const slaResp = await fetch(`${ML_API_BASE}/shipments/${shippingId}/sla`, {
    headers,
    cache: "no-store",
  });
  if (slaResp.ok) {
    const sla = await slaResp.json();
    const d = sla?.expected_date;
    if (typeof d === "string") {
      const msSla = Date.parse(d);
      if (Number.isFinite(msSla)) return new Date(msSla).toISOString();
    }
  }
  // 2) Fallback: campos de limite dentro do próprio envio.
  const shipResp = await fetch(`${ML_API_BASE}/shipments/${shippingId}`, {
    headers,
    cache: "no-store",
  });
  if (!shipResp.ok) return null;
  const ship = await shipResp.json();
  const data = acharPrazoML(ship);
  if (!data) return null;
  const ms = Date.parse(data);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function prazosShopee(
  pedidoIds: string[]
): Promise<Map<string, string | null>> {
  const resultado = new Map<string, string | null>();
  const sessao = await getValidShopeeAccessToken();
  if (!sessao) return resultado;
  const { accessToken, shopId } = sessao;
  for (let i = 0; i < pedidoIds.length; i += 50) {
    const lote = pedidoIds.slice(i, i + 50);
    const url = new URL(
      signAuthenticatedRequest("/api/v2/order/get_order_detail", accessToken, shopId)
    );
    url.searchParams.set("order_sn_list", lote.join(","));
    url.searchParams.set("response_optional_fields", "ship_by_date");
    try {
      const resp = await fetch(url.toString(), { cache: "no-store" });
      if (!resp.ok) continue;
      const data = await resp.json();
      const lista: { order_sn: string; ship_by_date?: number }[] =
        data?.response?.order_list ?? [];
      for (const d of lista) {
        resultado.set(
          d.order_sn,
          d.ship_by_date ? new Date(d.ship_by_date * 1000).toISOString() : null
        );
      }
    } catch (err) {
      console.error("[prazos] erro Shopee:", err);
    }
  }
  return resultado;
}

async function emLotes<T>(itens: T[], tamanho: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < itens.length; i += tamanho) {
    await Promise.all(itens.slice(i, i + tamanho).map(fn));
  }
}

// Devolve chave ("ml:123" / "shopee:SN") → prazo em epoch ms, só dos
// pedidos pendentes de despacho que têm prazo conhecido.
export async function carregarPrazos(
  pedidos: OrderSummary[]
): Promise<Map<string, number>> {
  const pendentes = pedidos.filter(
    (o) => pedidoFoiVendido(o) && !statusIndicaDespachado(o.shippingStatus)
  );
  const mapa = new Map<string, number>();
  diagPrazos.pendentes = pendentes.length;
  diagPrazos.erros = [];
  if (pendentes.length === 0) return mapa;

  await garantirTabela();
  const existentes = (await sql`
    SELECT plataforma, pedido_id, prazo, buscado_em FROM pedido_prazos
  `) as { plataforma: string; pedido_id: string; prazo: string | null; buscado_em: string }[];
  const porChave = new Map(
    existentes.map((r) => [chavePrazo(r.plataforma, r.pedido_id), r])
  );

  const limite = Date.now() - REFRESH_HORAS * 60 * 60 * 1000;
  const faltando = pendentes.filter((o) => {
    const r = porChave.get(chavePrazo(o.plataforma, o.id));
    return !r || new Date(r.buscado_em).getTime() < limite;
  });
  // Os mais antigos primeiro (são os que vencem antes).
  faltando.sort(
    (a, b) =>
      new Date(a.dateCreated as unknown as string).getTime() -
      new Date(b.dateCreated as unknown as string).getTime()
  );
  const lote = faltando.slice(0, MAX_BUSCAS_POR_CHAMADA);
  diagPrazos.faltando = faltando.length;
  diagPrazos.lote = lote.length;

  const novos = new Map<string, string | null>();
  const ml = lote.filter((o) => o.plataforma === "ml");
  if (ml.length > 0) {
    const auth = await getValidMLAccessToken();
    if (auth) {
      await emLotes(ml, CONCORRENCIA, async (o) => {
        try {
          novos.set(chavePrazo("ml", o.id), await prazoML(String(o.id), auth.accessToken));
        } catch (err) {
          console.error("[prazos] erro ML", o.id, err);
          if (diagPrazos.erros.length < 3) diagPrazos.erros.push("ML " + String(err).slice(0, 160));
        }
      });
    }
  }
  const sp = lote.filter((o) => o.plataforma === "shopee");
  if (sp.length > 0) {
    const r = await prazosShopee(sp.map((o) => String(o.id)));
    for (const [sn, prazo] of r) novos.set(chavePrazo("shopee", sn), prazo);
  }

  diagPrazos.novos = novos.size;
  diagPrazos.novosComPrazo = [...novos.values()].filter((v) => !!v).length;

  for (const [chave, prazo] of novos) {
    const [plataforma, ...resto] = chave.split(":");
    const pedidoId = resto.join(":");
    try {
      await sql`
        INSERT INTO pedido_prazos (plataforma, pedido_id, prazo, buscado_em)
        VALUES (${plataforma}, ${pedidoId}, ${prazo}, now())
        ON CONFLICT (plataforma, pedido_id) DO UPDATE SET
          prazo = EXCLUDED.prazo, buscado_em = now()
      `;
    } catch (err) {
      console.error("[prazos] erro ao gravar", chave, err);
      if (diagPrazos.erros.length < 3) diagPrazos.erros.push("DB " + String(err).slice(0, 160));
    }
    porChave.set(chave, {
      plataforma,
      pedido_id: pedidoId,
      prazo,
      buscado_em: new Date().toISOString(),
    });
  }

  for (const o of pendentes) {
    const r = porChave.get(chavePrazo(o.plataforma, o.id));
    if (r?.prazo) {
      const ms = Date.parse(r.prazo);
      if (Number.isFinite(ms)) mapa.set(chavePrazo(o.plataforma, o.id), ms);
    }
  }
  return mapa;
}
