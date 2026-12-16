import { sql } from "@/lib/db";
import type { OrderSummary } from "@/lib/ml-orders";
import { ensureUpsellerTables } from "./schema";
import { getConfig } from "./ingest";

// UpSeller como fonte dos pedidos de producao e baixa de estoque
// (2026-12-15). So vale quando upseller_config.modo = 'ativo'. Em 'paralelo'
// nada muda: o sistema segue lendo so as APIs do ML/Shopee.
//
// Regras:
// - Pedidos Full ficam so na API (UpSeller nao lista Full nas filas de envio).
// - Para o mesmo pedido, a versao do UpSeller vence a da API (SKU certo).
// - A chave de baixa continua (plataforma, pedido_id, placa_id), a mesma da
//   API: o mesmo pedido nunca desconta duas vezes.

export async function modoUpseller(): Promise<"paralelo" | "ativo"> {
  const m = await getConfig("modo");
  return m === "ativo" ? "ativo" : "paralelo";
}

interface RowUp {
  plataforma: string;
  pedido_id: string;
  conta: string | null;
  estado: string | null;
  anulado: boolean;
  pago_em: string | null;
  criado_em: string | null;
  primeira_leitura: string;
  itens: {
    sku: string;
    titulo: string;
    attr: string;
    qtd: number;
    itemId: string;
    cancelado: boolean;
  }[];
}

function vendidoUp(r: RowUp, itensValidos: number): boolean {
  return !r.anulado && r.estado !== "unpaid" && r.estado !== "ignore" && itensValidos > 0;
}

function paraOrderSummary(r: RowUp): OrderSummary {
  const plat: "ml" | "shopee" = r.plataforma === "shopee" ? "shopee" : "ml";
  const itens = (r.itens ?? []).filter((i) => !i.cancelado);
  const vendido = vendidoUp(r, itens.length);
  const enviado = r.estado === "shipped";
  const status =
    plat === "ml"
      ? vendido
        ? "paid"
        : "cancelled"
      : vendido
        ? enviado
          ? "SHIPPED"
          : "READY_TO_SHIP"
        : "CANCELLED";
  return {
    id: plat === "ml" && /^\d+$/.test(r.pedido_id) ? Number(r.pedido_id) : r.pedido_id,
    conta: r.conta ?? undefined,
    dateCreated: r.pago_em ?? r.criado_em ?? r.primeira_leitura,
    buyerNickname: "",
    items: itens.map((i) => {
      let itemId = i.itemId ?? "";
      if (plat === "ml" && /^\d+$/.test(itemId)) itemId = "MLB" + itemId;
      return {
        itemId,
        title: `${i.titulo ?? ""} ${i.attr ?? ""}`.trim(),
        quantity: i.qtd,
        sku: i.sku || "",
        hasCustomSku: Boolean(i.sku),
        thumbnail: null,
      };
    }),
    totalAmount: 0,
    status,
    shippingMode: "Upseller",
    shippingStatus: enviado ? "shipped" : "ready_to_ship",
    plataforma: plat,
  };
}

export async function pedidosUpseller(diasJanela: number): Promise<OrderSummary[]> {
  await ensureUpsellerTables();
  const rows = (await sql`
    SELECT plataforma, pedido_id, conta, estado, anulado, pago_em, criado_em, primeira_leitura, itens
    FROM upseller_pedidos
    WHERE plataforma IN ('mercado', 'shopee')
      AND eh_full = false
      AND COALESCE(pago_em, criado_em, primeira_leitura) >= now() - (${diasJanela} || ' days')::interval
  `) as RowUp[];
  return rows.map(paraOrderSummary);
}

// Junta API + UpSeller. UpSeller vence, exceto pedido Full vindo da API.
export function mesclarPedidos(api: OrderSummary[], up: OrderSummary[]): OrderSummary[] {
  const key = (o: OrderSummary) => `${o.plataforma}|${o.id}`;
  // Fonte unica = UpSeller. Da API so ficam os pedidos Full (o UpSeller nao os
  // traz). Pedido normal da API que o UpSeller nao tem e descartado — evita
  // duplicar e mantem o UpSeller como verdade.
  const mapa = new Map<string, OrderSummary>();
  for (const o of api) {
    if (o.shippingMode === "Full") mapa.set(key(o), o);
  }
  for (const o of up) {
    const k = key(o);
    const existente = mapa.get(k);
    if (existente && existente.shippingMode === "Full") continue;
    mapa.set(k, { ...o, conta: o.conta ?? existente?.conta });
  }
  return Array.from(mapa.values());
}

export async function mesclarSeAtivo(
  api: OrderSummary[],
  diasJanela: number,
  forcarAtivo = false
): Promise<{ pedidos: OrderSummary[]; modo: "paralelo" | "ativo"; doUpseller: number }> {
  const modo = forcarAtivo ? "ativo" : await modoUpseller();
  if (modo !== "ativo") return { pedidos: api, modo, doUpseller: 0 };
  const up = await pedidosUpseller(diasJanela);
  return { pedidos: mesclarPedidos(api, up), modo, doUpseller: up.length };
}
