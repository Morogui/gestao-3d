import { createHash, timingSafeEqual } from "crypto";
import { sql } from "@/lib/db";
import type { OrderSummary } from "@/lib/ml-orders";
import { DbPlacaRow, toPlacaRow } from "@/lib/placas";
import { resolverBaixaDoPedido, SkuPlacaMap } from "@/lib/demanda";
import { ensureUpsellerTables } from "./schema";

export interface UpItem {
  sku: string;
  titulo: string;
  attr: string;
  qtd: number;
  itemId: string;
  cancelado: boolean;
}

export interface UpPedido {
  plataforma: string; // mercado | shopee | tiktok
  pedidoId: string;
  conta: string;
  upNumero: string;
  estado: string;
  anulado: boolean;
  etiqueta: boolean;
  full: boolean;
  envio: string;
  criadoEm: string | null;
  pagoEm: string | null;
  enviadoEm: string | null;
  itens: UpItem[];
}

function sha(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

export async function getConfig(chave: string): Promise<string | null> {
  await ensureUpsellerTables();
  const r = (await sql`SELECT valor FROM upseller_config WHERE chave = ${chave}`) as {
    valor: string;
  }[];
  return r[0]?.valor ?? null;
}

export async function setConfig(chave: string, valor: string) {
  await ensureUpsellerTables();
  await sql`
    INSERT INTO upseller_config (chave, valor, atualizado_em) VALUES (${chave}, ${valor}, now())
    ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()
  `;
}

export async function gerarToken(): Promise<string> {
  const token = "ups_" + createHash("sha256").update(String(Math.random()) + Date.now() + process.pid).digest("hex").slice(0, 8) + createHash("sha256").update(String(Math.random()) + Date.now()).digest("hex");
  await setConfig("token_hash", sha(token));
  return token;
}

export async function tokenValido(token: unknown): Promise<boolean> {
  if (typeof token !== "string" || token.length < 20) return false;
  const guardado = await getConfig("token_hash");
  if (!guardado) return false;
  const a = Buffer.from(sha(token));
  const b = Buffer.from(guardado);
  return a.length === b.length && timingSafeEqual(a, b);
}

function ts(v: string | null | undefined): string | null {
  if (!v) return null;
  // UpSeller manda "YYYY-MM-DD HH:mm:ss" (horario de Brasilia).
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(v);
  return m ? `${m[1]}T${m[2]}-03:00` : null;
}

export async function iniciarLeitura(origem: string): Promise<number> {
  await ensureUpsellerTables();
  const r = (await sql`
    INSERT INTO upseller_leituras (origem) VALUES (${origem}) RETURNING id
  `) as { id: number }[];
  return r[0].id;
}

export async function gravarLote(leituraId: number, pedidos: UpPedido[]) {
  await ensureUpsellerTables();
  let novos = 0;
  let atualizados = 0;
  for (const p of pedidos) {
    if (!p.pedidoId || !p.plataforma) continue;
    const r = (await sql`
      INSERT INTO upseller_pedidos
        (plataforma, pedido_id, conta, up_numero, estado, anulado, etiqueta, eh_full, envio,
         criado_em, pago_em, enviado_em, itens, leitura_id, ultima_leitura)
      VALUES
        (${p.plataforma}, ${p.pedidoId}, ${p.conta}, ${p.upNumero}, ${p.estado}, ${p.anulado},
         ${p.etiqueta}, ${p.full}, ${p.envio}, ${ts(p.criadoEm)}, ${ts(p.pagoEm)}, ${ts(p.enviadoEm)},
         ${JSON.stringify(p.itens ?? [])}::jsonb, ${leituraId}, now())
      ON CONFLICT (plataforma, pedido_id) DO UPDATE SET
        conta = EXCLUDED.conta, up_numero = EXCLUDED.up_numero, estado = EXCLUDED.estado,
        anulado = EXCLUDED.anulado, etiqueta = EXCLUDED.etiqueta, eh_full = EXCLUDED.eh_full,
        envio = EXCLUDED.envio, criado_em = EXCLUDED.criado_em, pago_em = EXCLUDED.pago_em,
        enviado_em = EXCLUDED.enviado_em, itens = EXCLUDED.itens,
        leitura_id = EXCLUDED.leitura_id, ultima_leitura = now()
      RETURNING (xmax = 0) AS novo
    `) as { novo: boolean }[];
    if (r[0]?.novo) novos += 1;
    else atualizados += 1;
  }
  await sql`
    UPDATE upseller_leituras
    SET pedidos = pedidos + ${novos + atualizados}, novos = novos + ${novos},
        atualizados = atualizados + ${atualizados}
    WHERE id = ${leituraId}
  `;
  return { novos, atualizados };
}

export async function concluirLeitura(
  leituraId: number,
  abas: unknown,
  erro: string | null
) {
  await sql`
    UPDATE upseller_leituras
    SET concluido_em = now(), abas = ${JSON.stringify(abas ?? {})}::jsonb, erro = ${erro}
    WHERE id = ${leituraId}
  `;
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

interface RowDb {
  plataforma: string;
  pedido_id: string;
  conta: string | null;
  estado: string | null;
  anulado: boolean;
  full: boolean;
  etiqueta: boolean;
  pago_em: string | null;
  itens: UpItem[];
}

export interface Divergencias {
  janelaDias: number;
  pedidosUpseller: number;
  pedidosComBaixaOk: number;
  semBaixaNaApi: { pedido: string; conta: string; estado: string; pecas: number }[];
  baixaSemUpseller: { pedido: string; placa: number; pecas: number }[];
  pecasDiferentes: { pedido: string; placa: number; upseller: number; api: number }[];
  semPlaca: { pedido: string; conta: string; sku: string; titulo: string }[];
  anuladoComBaixa: { pedido: string; placa: number; pecas: number }[];
  naoVendidoComBaixa: { pedido: string; estado: string; placa: number; pecas: number }[];
  geraProducao: { total: number; pecas: number };
}

const JANELA_DIAS = 10;

export async function calcularDivergencias(): Promise<Divergencias> {
  await ensureUpsellerTables();
  const rows = (await sql`
    SELECT plataforma, pedido_id, conta, estado, anulado, eh_full AS full, etiqueta, pago_em, itens
    FROM upseller_pedidos
    WHERE plataforma IN ('mercado', 'shopee')
      AND COALESCE(pago_em, criado_em, primeira_leitura) >= now() - (${JANELA_DIAS} || ' days')::interval
  `) as RowDb[];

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
  const skuPlacaRows = (await sql`
    SELECT sku, placa_id, pecas_por_unidade FROM sku_placa
  `) as { sku: string; placa_id: number; pecas_por_unidade: string }[];
  const skuPlacaMap: SkuPlacaMap = new Map();
  for (const r of skuPlacaRows) {
    const k = normalize(r.sku);
    const l = skuPlacaMap.get(k) ?? [];
    l.push({ placaId: r.placa_id, pecasPorUnidade: Number(r.pecas_por_unidade) });
    skuPlacaMap.set(k, l);
  }

  const baixas = (await sql`
    SELECT plataforma, pedido_id, placa_id, pecas FROM baixas_estoque_vendas
  `) as { plataforma: string; pedido_id: string; placa_id: number; pecas: number }[];
  const baixaMap = new Map<string, number>();
  const baixasPorPedido = new Map<string, { placa: number; pecas: number }[]>();
  for (const b of baixas) {
    const pk = `${b.plataforma}|${b.pedido_id}`;
    baixaMap.set(`${pk}|${b.placa_id}`, Number(b.pecas));
    const l = baixasPorPedido.get(pk) ?? [];
    l.push({ placa: b.placa_id, pecas: Number(b.pecas) });
    baixasPorPedido.set(pk, l);
  }

  const out: Divergencias = {
    janelaDias: JANELA_DIAS,
    pedidosUpseller: rows.length,
    pedidosComBaixaOk: 0,
    semBaixaNaApi: [],
    baixaSemUpseller: [],
    pecasDiferentes: [],
    semPlaca: [],
    anuladoComBaixa: [],
    naoVendidoComBaixa: [],
    geraProducao: { total: 0, pecas: 0 },
  };

  const vistos = new Set<string>();
  for (const r of rows) {
    const plat = r.plataforma === "shopee" ? "shopee" : "ml";
    const pk = `${plat}|${r.pedido_id}`;
    vistos.add(pk);
    if (r.full) continue; // Full fica so na API

    const itens = (r.itens ?? []).filter((i) => !i.cancelado);
    const vendido =
      !r.anulado && r.estado !== "unpaid" && r.estado !== "ignore" && itens.length > 0;

    const existentes = baixasPorPedido.get(pk) ?? [];
    if (!vendido) {
      for (const b of existentes) {
        if (r.anulado) out.anuladoComBaixa.push({ pedido: r.pedido_id, ...b });
        else out.naoVendidoComBaixa.push({ pedido: r.pedido_id, estado: r.estado ?? "", ...b });
      }
      continue;
    }

    const resumo: OrderSummary = {
      id: r.pedido_id,
      conta: r.conta ?? undefined,
      dateCreated: r.pago_em ?? new Date().toISOString(),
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
          thumbnail: "",
        };
      }),
      totalAmount: 0,
      status: "paid",
      shippingMode: "",
      shippingStatus: "",
      plataforma: plat,
    } as unknown as OrderSummary;

    const esperadas = resolverBaixaDoPedido(resumo, placas, skuPlacaMap);
    if (esperadas.length === 0) {
      for (const i of itens) {
        out.semPlaca.push({
          pedido: r.pedido_id,
          conta: r.conta ?? "",
          sku: i.sku ?? "",
          titulo: i.titulo ?? "",
        });
      }
      continue;
    }

    let ok = true;
    for (const e of esperadas) {
      if (e.pecas <= 0) continue;
      const api = baixaMap.get(`${pk}|${e.placaId}`);
      if (api === undefined) {
        ok = false;
        out.semBaixaNaApi.push({
          pedido: r.pedido_id,
          conta: r.conta ?? "",
          estado: r.estado ?? "",
          pecas: e.pecas,
        });
      } else if (api !== e.pecas) {
        ok = false;
        out.pecasDiferentes.push({
          pedido: r.pedido_id,
          placa: e.placaId,
          upseller: e.pecas,
          api,
        });
      }
    }
    if (ok) out.pedidosComBaixaOk += 1;
    // Pedido vendido que ainda nao saiu (sem etiqueta/envio) = demanda de producao.
    if (r.estado !== "shipped") {
      out.geraProducao.total += 1;
      out.geraProducao.pecas += esperadas.reduce((s, e) => s + Math.max(0, e.pecas), 0);
    }
  }

  for (const [pk, lista] of baixasPorPedido) {
    if (vistos.has(pk)) continue;
    for (const b of lista) {
      out.baixaSemUpseller.push({ pedido: pk.split("|")[1], placa: b.placa, pecas: b.pecas });
    }
  }

  const cap = <T,>(a: T[]) => a.slice(0, 40);
  out.semBaixaNaApi = cap(out.semBaixaNaApi);
  out.baixaSemUpseller = cap(out.baixaSemUpseller);
  out.pecasDiferentes = cap(out.pecasDiferentes);
  out.semPlaca = cap(out.semPlaca);
  out.anuladoComBaixa = cap(out.anuladoComBaixa);
  out.naoVendidoComBaixa = cap(out.naoVendidoComBaixa);
  return out;
}
