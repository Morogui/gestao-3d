/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getValidMLAccessToken } from "@/lib/ml-auth";
import { GET as getPrecificacaoProdutos } from "@/app/api/precificacao/produtos/route";
import { ConfigPrecificacao, DEFAULT_CONFIG_PRECIFICACAO, calcularML } from "@/lib/precificacao";
import { CONFIG_PADRAO_PROMOCOES_ML, ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const API = "https://api.mercadolibre.com";

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .trim();
}

let ultimoStatus = 0;

async function mlGet(path: string, token: string): Promise<any> {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    ultimoStatus = r.status;
    if ((r.status === 429 || r.status >= 500) && i < 4) {
      await new Promise((s) => setTimeout(s, 900 * (i + 1)));
      continue;
    }
    if (!r.ok) return null;
    return r.json().catch(() => null);
  }
  return null;
}


async function carregarConfigPrecificacao(): Promise<ConfigPrecificacao> {
  const rows = (await sql`
    SELECT imposto_pct, ads_pct_ml, ads_pct_shopee, afiliado_pct_ml, afiliado_pct_shopee, embalagem_custo,
           margem_desejada_pct, reembolso_flex_ml, custo_flex_ml, armazenagem_full_ml
    FROM precificacao_config ORDER BY id DESC LIMIT 1
  `) as any[];
  if (!rows.length) return DEFAULT_CONFIG_PRECIFICACAO;
  const c = rows[0];
  return {
    impostoPct: Number(c.imposto_pct),
    adsPctML: Number(c.ads_pct_ml),
    adsPctShopee: Number(c.ads_pct_shopee),
    afiliadoPctML: Number(c.afiliado_pct_ml),
    afiliadoPctShopee: Number(c.afiliado_pct_shopee),
    embalagemCusto: Number(c.embalagem_custo),
    margemDesejadaPct: Number(c.margem_desejada_pct),
    reembolsoFlexML: Number(c.reembolso_flex_ml),
    custoFlexML: Number(c.custo_flex_ml),
    armazenagemFullML: Number(c.armazenagem_full_ml),
  };
}

// Preço de venda de cada SKU direto da API do ML (anúncios ativos; por variação quando houver).
async function precosDaApi(): Promise<{ precos: Map<string, number>; erro: string | null; amostra: any[] }> {
  const inicioMs = Date.now();
  const precos = new Map<string, number>();
  const amostra: any[] = [];
  const tk = await getValidMLAccessToken();
  if (!tk) return { precos, erro: "ML desconectado", amostra };

  const ids: string[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const j = await mlGet(`/users/${tk.userId}/items/search?status=active&limit=100&offset=${offset}`, tk.accessToken);
    if (!j) {
      if (offset === 0) return { precos, erro: "Falha ao listar anúncios no ML", amostra };
      break;
    }
    const res: string[] = j.results ?? [];
    ids.push(...res);
    if (res.length < 100 || ids.length >= Number(j.paging?.total ?? 0)) break;
  }

  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  // sequencial (o ML devolve 429 com muitas chamadas em paralelo)
  const respostas: any[] = [];
  const statusFalhas: number[] = [];
  const attrs = "id,price,original_price,sale_price,seller_custom_field,variations,attributes";
  for (const l of lotes) {
    let r = await mlGet(`/items?ids=${l.join(",")}&attributes=${attrs}`, tk.accessToken);
    if (!Array.isArray(r)) {
      statusFalhas.push(ultimoStatus);
      // lote falhou (403 em algum item derruba o lote todo): busca item a item, 8 em paralelo
      const partes: any[] = [];
      for (let k = 0; k < l.length; k += 8) {
        if (Date.now() - inicioMs > 24_000) break;
        const grupo = await Promise.all(
          l.slice(k, k + 8).map((id) => mlGet(`/items/${id}?attributes=${attrs}`, tk.accessToken))
        );
        for (const g of grupo) if (g && g.id) partes.push({ code: 200, body: g });
      }
      r = partes;
    }
    respostas.push(r);
  }
  const doAtributo = (attrs: any[] | undefined) =>
    (attrs ?? []).find((a) => a?.id === "SELLER_SKU")?.value_name as string | undefined;
  const guardar = (sku: string | undefined, preco: unknown) => {
    const n = Number(preco);
    if (!sku || !(n > 0)) return;
    const k = norm(String(sku));
    if (!precos.has(k)) precos.set(k, n);
  };
  // Preço efetivo (o que o comprador paga) por anúncio: endpoint sale_price do ML.
  // O campo price do multiget é sempre o preço cheio; sale_price vem nulo ali.
  const vendaPorItem = new Map<string, { amount: number; regular: number }>();
  {
    const todosIds: string[] = [];
    for (const r of respostas) if (Array.isArray(r)) for (const e of r) if (e?.body?.id) todosIds.push(e.body.id);
    for (let k = 0; k < todosIds.length; k += 8) {
      if (Date.now() - inicioMs > 40_000) break;
      const grupo = await Promise.all(
        todosIds.slice(k, k + 8).map((id) => mlGet(`/items/${id}/sale_price?context=channel_marketplace`, tk.accessToken))
      );
      grupo.forEach((g, i) => {
        const amount = Number(g?.amount ?? 0);
        if (amount > 0) vendaPorItem.set(todosIds[k + i], { amount, regular: Number(g?.regular_amount ?? amount) });
      });
    }
  }
  for (const r of respostas) {
    if (!Array.isArray(r)) continue;
    for (const e of r) {
      const b = e?.body;
      if (!b?.id) continue;
      // Preço de venda = o que o comprador paga: preço de promoção ativa (sale_price) quando existir.
      const sp = vendaPorItem.get(b.id);
      const promo = Number(sp?.amount ?? b.sale_price?.amount ?? 0);
      const regular = Number(sp?.regular ?? b.sale_price?.regular_amount ?? b.price ?? 0);
      if (amostra.length < 3) amostra.push({ id: b.id, price: b.price, original_price: b.original_price, sale_price: b.sale_price ?? null, nVar: b.variations?.length ?? 0 });
      if (Array.isArray(b.variations) && b.variations.length) {
        for (const v of b.variations) {
          const base = Number(v.price ?? b.price);
          // promo em % do item aplicada proporcionalmente à variação
          const venda = promo > 0 && regular > 0 && promo < regular ? Math.round(base * (promo / regular) * 100) / 100 : base;
          guardar(v.seller_custom_field || doAtributo(v.attributes), venda);
        }
      } else {
        guardar(b.seller_custom_field || doAtributo(b.attributes), promo > 0 && promo < regular ? promo : b.price);
      }
    }
  }
  amostra.push({
    debug: {
      ids: ids.length,
      lotes: lotes.length,
      lotesNulos: statusFalhas.length,
      statusFalhas,
      itensLidos: respostas.reduce((n, r) => n + (Array.isArray(r) ? r.length : 0), 0),
      skusComPreco: precos.size,
      vendaPorItem: vendaPorItem.size,
    },
  });
  return { precos, erro: null, amostra };
}

// Lista os SKUs da Precificacao (ML) com o preço de venda da API do ML,
// a margem calculada nesse preço e a faixa de preco do robo de promocoes.
export async function GET() {
  await ensureRobosTables();
  const [resp, cfg, api] = await Promise.all([getPrecificacaoProdutos(), carregarConfigPrecificacao(), precosDaApi()]);
  const lista = (await resp.json()) as any[];
  const lims = (await sql`SELECT sku_norm, preco_min, preco_max, desc_max_pct, preco_relampago FROM robo_promo_limites`) as any[];
  const mapa = new Map(lims.map((l) => [l.sku_norm as string, l]));
  const roboRows = (await sql`SELECT config FROM robos WHERE slug = 'promocoes-ml'`) as any[];
  const descMaxGlobal = Number(
    (roboRows[0]?.config as any)?.desconto_max_pct ?? CONFIG_PADRAO_PROMOCOES_ML.desconto_max_pct
  );
  const descMaxRelampago = Number((roboRows[0]?.config as any)?.desconto_max_relampago_pct ?? 0);
  const skus = lista
    .filter((p) => p.sku && p.ativoML !== false)
    .map((p) => {
      const l = mapa.get(norm(p.sku));
      const precoApi = api.precos.get(norm(p.sku)) ?? null;
      let margemPct: number | null = null;
      let margemPiorPct: number | null = null;
      if (precoApi != null) {
        // Pior cenário: Premium + Ads ligado (sem Afiliado) + Full/Coleta (sem Flex) + sem rebate
        try {
          margemPiorPct = calcularML(precoApi, p.pesoEnvioKg, p.custoProducao, p.embalagemCusto, p.reembolsoFlexML, cfg, false, true, false, "premium", true, 0).margemPct;
        } catch {
          margemPiorPct = null;
        }
        try {
          margemPct = calcularML(
            precoApi,
            p.pesoEnvioKg,
            p.custoProducao,
            p.embalagemCusto,
            p.reembolsoFlexML,
            cfg,
            p.enviadoPorFlexML,
            p.usaAdsML,
            p.usaAfiliadoML,
            p.tipoAnuncioML,
            p.enviadoPorFull,
            0
          ).margemPct;
        } catch {
          margemPct = null;
        }
      }
      return {
        sku: p.sku as string,
        nome: (p.nome ?? p.titulo ?? "") as string,
        precoML: precoApi,
        margemPct,
        margemPiorPct,
        precoPrecificacao: Number(p.precoVendaML ?? 0),
        precoMin: l?.preco_min != null ? Number(l.preco_min) : null,
        precoMax: l?.preco_max != null ? Number(l.preco_max) : null,
        descMaxPct: l?.desc_max_pct != null ? Number(l.desc_max_pct) : null,
        precoRelampago: l?.preco_relampago != null ? Number(l.preco_relampago) : null,
      };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku));
  return NextResponse.json({ skus, erroApi: api.erro, amostraApi: api.amostra, descMaxGlobal, descMaxRelampago });
}

// Grava o preço do ML como preço de venda ML da Precificação: { sku, preco }. Só mexe nesse campo.
export async function POST(request: NextRequest) {
  const b = (await request.json()) as { sku?: string; preco?: number };
  const preco = Number(b.preco);
  if (!b.sku || !(preco > 0)) return NextResponse.json({ error: "sku e preço obrigatórios" }, { status: 400 });
  const chave = norm(b.sku);
  const prods = (await sql`SELECT id, sku FROM produtos`) as any[];
  const prod = prods.find((p) => p.sku && norm(String(p.sku)) === chave);
  if (prod) {
    await sql`
      INSERT INTO precificacao_produtos (produto_id, preco_venda_ml, atualizado_em)
      VALUES (${prod.id}, ${preco}, now())
      ON CONFLICT (produto_id) DO UPDATE SET preco_venda_ml = EXCLUDED.preco_venda_ml, atualizado_em = now()
    `;
    return NextResponse.json({ ok: true });
  }
  const virts = (await sql`SELECT id, sku FROM precificacao_sku_virtual`) as any[];
  const virt = virts.find((v) => norm(String(v.sku)) === chave);
  if (virt) {
    await sql`UPDATE precificacao_sku_virtual SET preco_venda_ml = ${preco}, atualizado_em = now() WHERE id = ${virt.id}`;
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "SKU não encontrado na Precificação" }, { status: 404 });
}

// Salva (ou limpa) a faixa de um SKU: { sku, precoMin, precoMax, descMaxPct } (null = sem limite).
// precoMin = "Preço a anunciar"; descMaxPct = desconto máximo permitido só para este SKU
// (vazio = vale o desconto máximo geral do robô).
export async function PUT(request: NextRequest) {
  await ensureRobosTables();
  const b = (await request.json()) as {
    sku?: string;
    precoMin?: number | null;
    precoMax?: number | null;
    descMaxPct?: number | null;
    precoRelampago?: number | null;
  };
  if (!b.sku) return NextResponse.json({ error: "sku obrigatório" }, { status: 400 });
  const rel = b.precoRelampago != null && Number(b.precoRelampago) > 0 ? Number(b.precoRelampago) : null;
  const min = b.precoMin != null && Number(b.precoMin) > 0 ? Number(b.precoMin) : null;
  const max = b.precoMax != null && Number(b.precoMax) > 0 ? Number(b.precoMax) : null;
  const desc =
    b.descMaxPct != null && Number(b.descMaxPct) >= 0 && Number(b.descMaxPct) <= 90 ? Number(b.descMaxPct) : null;
  if (min != null && max != null && min > max) {
    return NextResponse.json({ error: "O preço mínimo não pode ser maior que o máximo" }, { status: 400 });
  }
  if (min == null && max == null && desc == null && rel == null) {
    await sql`DELETE FROM robo_promo_limites WHERE sku_norm = ${norm(b.sku)}`;
  } else {
    await sql`
      INSERT INTO robo_promo_limites (sku_norm, sku, preco_min, preco_max, desc_max_pct, preco_relampago, atualizado_em)
      VALUES (${norm(b.sku)}, ${b.sku}, ${min}, ${max}, ${desc}, ${rel}, now())
      ON CONFLICT (sku_norm) DO UPDATE
      SET sku = EXCLUDED.sku, preco_min = EXCLUDED.preco_min, preco_max = EXCLUDED.preco_max,
          desc_max_pct = EXCLUDED.desc_max_pct, preco_relampago = EXCLUDED.preco_relampago, atualizado_em = now()
    `;
  }
  return NextResponse.json({ ok: true });
}
