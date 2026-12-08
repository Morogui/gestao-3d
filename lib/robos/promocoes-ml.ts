/* eslint-disable @typescript-eslint/no-explicit-any */
import { sql } from "@/lib/db";
import { getValidMLAccessToken } from "@/lib/ml-auth";
import { GET as getPrecificacaoProdutos } from "@/app/api/precificacao/produtos/route";
import { ConfigPrecificacao, DEFAULT_CONFIG_PRECIFICACAO, calcularML } from "@/lib/precificacao";
import {
  AcaoRow,
  CONFIG_PADRAO_PROMOCOES_ML,
  ModoRobo,
  RoboRow,
  ensureRobosTables,
} from "./schema";

// Robo de promocoes do Mercado Livre (conta Morolar).
//
// Regras (skill regras-promocoes-ml, definidas pelo Guilherme em 10/11/2026):
// - Preco-alvo = "Preco ML" do SKU na aba Precificacao (sempre lido da API da
//   Precificacao, assim como a margem).
// - O Preco ML e o PRECO MAXIMO (08/12/2026): o robo nunca propoe preco acima dele.
//   Se o ML exigir um preco acima do Preco ML (desconto minimo), ignora o anuncio.
// - Se o ML barrar o preco-alvo (faixa min/max da campanha), entra no preco que o
//   ML aceitar (sempre <= Preco ML) SOMENTE se a margem nesse preco ficar no maximo
//   `trava_pp` pontos percentuais abaixo da margem que o painel mostra no Preco ML
//   do SKU.
// - Nunca sai de promocao, nao exclui/pausa anuncio, nao muda preco cheio.
// - Rebate/reducao de tarifa so entra no calculo quando a promocao e de reducao de
//   tarifa (nome contem "tarifa") -- caso contrario fica zerado (conservador).
//
// Modo 'simulacao': grava propostas em robo_acoes; voce aprova na aba Robos.
// Modo 'autonomo': executa sozinho as que passam nas travas (com como desfazer).

const API = "https://api.mercadolibre.com";
const SLUG = "promocoes-ml";
const ORCAMENTO_MS = 50_000;

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .trim();
}

async function mlFetch(
  path: string,
  token: string,
  init?: RequestInit,
  tentativas = 2
): Promise<{ status: number; json: any }> {
  for (let i = 0; i <= tentativas; i++) {
    const r = await fetch(API + path, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
    if ((r.status === 429 || r.status >= 500) && i < tentativas) {
      await new Promise((s) => setTimeout(s, 800 * (i + 1)));
      continue;
    }
    let json: any = null;
    try {
      json = await r.json();
    } catch {
      /* corpo vazio */
    }
    return { status: r.status, json };
  }
  return { status: 0, json: null };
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

interface LinhaPreco {
  sku: string;
  precoML: number;
  margemRef: number;
  p: any;
}

async function carregarPrecificacao(): Promise<Map<string, LinhaPreco>> {
  const resp = await getPrecificacaoProdutos();
  const lista = (await resp.json()) as any[];
  const mapa = new Map<string, LinhaPreco>();
  for (const p of lista) {
    if (!p.sku || p.ativoML === false) continue;
    if (!(p.precoVendaML > 0) || !p.resultadoML) continue;
    mapa.set(norm(p.sku), {
      sku: p.sku,
      precoML: Number(p.precoVendaML),
      margemRef: Number(p.resultadoML.margemPct),
      p,
    });
  }
  return mapa;
}

function margemNoPreco(l: LinhaPreco, preco: number, cfg: ConfigPrecificacao, rebate: number): number {
  const p = l.p;
  return calcularML(
    preco,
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
    rebate
  ).margemPct;
}

// SKUs de um anuncio (item inteiro ou cada variacao), via multiget do ML.
async function skusDosItens(ids: string[], token: string): Promise<Map<string, { titulo: string; skus: string[] }>> {
  const out = new Map<string, { titulo: string; skus: string[] }>();
  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    const r = await mlFetch(
      `/items?ids=${lote.join(",")}&attributes=id,title,seller_custom_field,variations,attributes`,
      token
    );
    if (!Array.isArray(r.json)) continue;
    for (const e of r.json) {
      const b = e?.body;
      if (!b?.id) continue;
      const skus: string[] = [];
      const doAtributo = (attrs: any[] | undefined) =>
        (attrs ?? []).find((a) => a?.id === "SELLER_SKU")?.value_name as string | undefined;
      if (Array.isArray(b.variations) && b.variations.length) {
        for (const v of b.variations) {
          const s = v.seller_custom_field || doAtributo(v.attributes);
          if (s) skus.push(String(s));
        }
      }
      if (!skus.length) {
        const s = b.seller_custom_field || doAtributo(b.attributes);
        if (s) skus.push(String(s));
      }
      out.set(b.id, { titulo: b.title ?? "", skus });
    }
  }
  return out;
}

export interface ResumoExecucao {
  modo: ModoRobo;
  promocoesLidas: number;
  candidatosLidos: number;
  propostas: number;
  executadas: number;
  erros: number;
  jaTratados: number;
  ignorados: Record<string, number>;
  parcial: boolean;
  amostraApi?: unknown;
}

function contar(m: Record<string, number>, chave: string) {
  m[chave] = (m[chave] ?? 0) + 1;
}

export async function carregarRobo(): Promise<RoboRow> {
  await ensureRobosTables();
  const rows = (await sql`SELECT * FROM robos WHERE slug = ${SLUG}`) as any[];
  return rows[0] as RoboRow;
}

export async function executarRoboPromocoesML(origem: "cron" | "manual"): Promise<
  { ok: true; resumo: ResumoExecucao } | { ok: false; motivo: string }
> {
  const inicio = Date.now();
  const robo = await carregarRobo();
  if (!robo.ativo) return { ok: false, motivo: "Robô desligado" };
  const cfgRobo = { ...CONFIG_PADRAO_PROMOCOES_ML, ...(robo.config as any) };

  const exec = (await sql`
    INSERT INTO robo_execucoes (robo_slug, origem, modo) VALUES (${SLUG}, ${origem}, ${robo.modo}) RETURNING id
  `) as any[];
  const execId = exec[0].id as number;

  const resumo: ResumoExecucao = {
    modo: robo.modo,
    promocoesLidas: 0,
    candidatosLidos: 0,
    propostas: 0,
    executadas: 0,
    erros: 0,
    jaTratados: 0,
    ignorados: {},
    parcial: false,
  };

  try {
    const tk = await getValidMLAccessToken();
    if (!tk) throw new Error("ML desconectado");
    const [precos, cfgPreco] = await Promise.all([carregarPrecificacao(), carregarConfigPrecificacao()]);
    const limRows = (await sql`SELECT sku_norm, preco_min, preco_max FROM robo_promo_limites`) as any[];
    const limites = new Map<string, { min: number | null; max: number | null }>(
      limRows.map((r) => [
        r.sku_norm as string,
        { min: r.preco_min != null ? Number(r.preco_min) : null, max: r.preco_max != null ? Number(r.preco_max) : null },
      ])
    );

    const lp = await mlFetch(`/seller-promotions/users/${tk.userId}?app_version=v2`, tk.accessToken);
    if (lp.status >= 400) throw new Error(`ML promoções HTTP ${lp.status}: ${JSON.stringify(lp.json).slice(0, 200)}`);
    const promos: any[] = (lp.json?.results ?? []).filter((p: any) => ["started", "pending"].includes(p.status));
    resumo.promocoesLidas = promos.length;

    const tratadas = (await sql`
      SELECT alvo, promocao_id FROM robo_acoes
      WHERE robo_slug = ${SLUG} AND status IN ('proposta','executada','recusada')
        AND criado_em > now() - interval '7 days'
    `) as any[];
    const jaFeitas = new Set(tratadas.map((r) => `${r.alvo}|${r.promocao_id}`));

    let acoesNaRodada = 0;

    for (const promo of promos) {
      if (Date.now() - inicio > ORCAMENTO_MS) {
        resumo.parcial = true;
        break;
      }
      if (!cfgRobo.tipos_permitidos.includes(promo.type)) {
        contar(resumo.ignorados, `tipo ${promo.type} não suportado`);
        continue;
      }
      const reduzTarifa = /tarifa/i.test(String(promo.name ?? ""));

      // candidatos da promocao (paginado)
      const candidatos: any[] = [];
      let searchAfter: string | null = null;
      let offset = 0;
      while (candidatos.length < cfgRobo.max_itens_por_promocao) {
        const q: string =
          `/seller-promotions/promotions/${promo.id}/items?promotion_type=${promo.type}&app_version=v2&status=candidate&limit=50` +
          (searchAfter ? `&search_after=${encodeURIComponent(searchAfter)}` : `&offset=${offset}`);
        const r = await mlFetch(q, tk.accessToken);
        if (r.status >= 400) break;
        if (!resumo.amostraApi && r.json?.results?.[0]) resumo.amostraApi = r.json.results[0];
        const res: any[] = r.json?.results ?? [];
        candidatos.push(...res.filter((x) => x.status === "candidate"));
        const prox = r.json?.paging?.searchAfter ?? r.json?.paging?.search_after ?? null;
        if (!res.length || (res.length < 50 && !prox)) break;
        if (prox) searchAfter = String(prox);
        else offset += 50;
        if (Date.now() - inicio > ORCAMENTO_MS) {
          resumo.parcial = true;
          break;
        }
      }
      resumo.candidatosLidos += candidatos.length;
      if (!candidatos.length) continue;

      const skusPorItem = await skusDosItens(
        candidatos.map((c) => c.id),
        tk.accessToken
      );

      for (const c of candidatos) {
        if (acoesNaRodada >= cfgRobo.max_acoes_por_execucao) {
          resumo.parcial = true;
          break;
        }
        if (jaFeitas.has(`${c.id}|${promo.id}`)) {
          resumo.jaTratados++;
          continue;
        }
        const info = skusPorItem.get(c.id);
        if (!info || !info.skus.length) {
          contar(resumo.ignorados, "anúncio sem SKU");
          continue;
        }
        const linhas = info.skus.map((s) => precos.get(norm(s)));
        if (linhas.some((l) => !l)) {
          contar(resumo.ignorados, "SKU sem Preço ML na Precificação");
          continue;
        }
        const ls = linhas as LinhaPreco[];

        const cheio = Number(c.original_price ?? c.price ?? 0);
        // Preço ML da Precificação = PREÇO MÁXIMO (nunca propor acima disso).
        const alvo = Math.max(...ls.map((l) => l.precoML));
        if (cheio > 0 && alvo >= cheio) {
          contar(resumo.ignorados, "Preço ML ≥ preço cheio (conferir cadastro)");
          continue;
        }
        const min = c.min_discounted_price != null ? Number(c.min_discounted_price) : null;
        const max = c.max_discounted_price != null ? Number(c.max_discounted_price) : null;
        // Faixa do Guilherme por SKU (preço mín = tenta entrar pelo mais barato;
        // máx = teto). Preço único por anúncio: interseção das faixas dos SKUs.
        const lims = info.skus.map((s) => limites.get(norm(s)));
        const temFaixa = lims.some((x) => x && (x.min != null || x.max != null));
        let faixaMin: number | null = null;
        let faixaMax: number | null = null;
        if (temFaixa) {
          for (const x of lims) {
            if (x?.min != null) faixaMin = Math.max(faixaMin ?? 0, x.min);
            if (x?.max != null) faixaMax = Math.min(faixaMax ?? Infinity, x.max);
          }
        }

        const avaliar = (p: number) => {
          let pior = Infinity;
          let refDoPior = 0;
          let reprovado: string | null = null;
          for (const l of ls) {
            const rebate = reduzTarifa ? Number(l.p.rebateML ?? 0) : 0;
            const nova = margemNoPreco(l, p, cfgPreco, rebate);
            const piso = Math.max(l.margemRef - cfgRobo.trava_pp, cfgRobo.piso_margem_pct);
            if (nova < pior) {
              pior = nova;
              refDoPior = l.margemRef;
            }
            if (nova < piso) reprovado = `margem ${nova.toFixed(1)}% < piso ${piso.toFixed(1)}% (SKU ${l.sku})`;
          }
          return { pior, refDoPior, reprovado };
        };

        let preco: number;
        let pior = Infinity;
        let refDoPior = 0;
        let motivoFaixa = "";
        if (temFaixa) {
          // menor preço que o ML aceita dentro da faixa; se a margem não fechar, sobe até o teto.
          // O teto nunca passa do Preço ML da Precificação.
          const inicio0 = Math.max(faixaMin ?? 0, min ?? 0, 0.01);
          const teto = Math.min(alvo, faixaMax ?? Infinity, max ?? Infinity, cheio > 0 ? cheio - 0.01 : Infinity);
          if (!(inicio0 <= teto)) {
            contar(resumo.ignorados, "faixa do SKU / exigência do ML acima do Preço ML");
            continue;
          }
          let achou: number | null = null;
          let ult = { pior: 0, refDoPior: 0, reprovado: null as string | null };
          for (let p = inicio0; p <= teto + 0.0001; p += 0.1) {
            const pr = Math.round(p * 100) / 100;
            const r = avaliar(pr);
            if (!r.reprovado) {
              achou = pr;
              ult = r;
              break;
            }
          }
          if (achou == null && teto - inicio0 > 0.0001) {
            const pr = Math.round(teto * 100) / 100;
            const r = avaliar(pr);
            if (!r.reprovado) {
              achou = pr;
              ult = r;
            }
          }
          if (achou == null) {
            contar(resumo.ignorados, "nenhum preço da faixa fecha a margem");
            continue;
          }
          preco = achou;
          pior = ult.pior;
          refDoPior = ult.refDoPior;
          motivoFaixa = ` · faixa do SKU R$ ${faixaMin?.toFixed(2) ?? "-"} a R$ ${Math.min(alvo, faixaMax ?? Infinity).toFixed(2)}`;
        } else {
          // Sem faixa: o Preço ML é o teto. O ML pode exigir preço MENOR (aceito se a
          // margem fechar), mas se exigir preço MAIOR que o Preço ML, ignora o anúncio.
          if (min != null && min > 0 && min > alvo + 0.005) {
            contar(resumo.ignorados, "ML exige preço acima do Preço ML (teto)");
            continue;
          }
          preco = alvo;
          if (max != null && max > 0 && preco > max) preco = max; // ML exige preço menor
          preco = Math.round(preco * 100) / 100;
          const r = avaliar(preco);
          if (r.reprovado) {
            contar(resumo.ignorados, "fora da trava de margem");
            continue;
          }
          pior = r.pior;
          refDoPior = r.refDoPior;
        }

        const detalhes = {
          preco_cheio: cheio,
          preco_alvo: alvo,
          faixa_ml: { min, max },
          skus: info.skus,
          reduz_tarifa: reduzTarifa,
          meli_percentage: c.meli_percentage ?? null,
        };
        const motivo = temFaixa
          ? `Menor preço aceito dentro da sua faixa: R$ ${preco.toFixed(2)}; margem ${pior.toFixed(1)}% (ref. ${refDoPior.toFixed(1)}%)${motivoFaixa}`
          : preco === alvo
            ? `Entra no Preço ML (R$ ${alvo.toFixed(2)}); margem ${pior.toFixed(1)}% (ref. ${refDoPior.toFixed(1)}%)`
            : `ML barrou R$ ${alvo.toFixed(2)}; aceita R$ ${preco.toFixed(2)}; margem ${pior.toFixed(1)}% dentro da trava de ${cfgRobo.trava_pp} p.p. (ref. ${refDoPior.toFixed(1)}%)`;

        const ins = (await sql`
          INSERT INTO robo_acoes
            (robo_slug, tipo, alvo, sku, titulo, promocao_id, promocao_nome, promocao_tipo,
             preco_atual, preco_proposto, margem_ref, margem_nova, motivo, status, detalhes)
          VALUES
            (${SLUG}, 'entrar_promocao', ${c.id}, ${info.skus.join(", ")}, ${info.titulo}, ${String(promo.id)},
             ${promo.name ?? null}, ${promo.type}, ${cheio || null}, ${preco}, ${refDoPior}, ${pior}, ${motivo},
             'proposta', ${JSON.stringify(detalhes)}::jsonb)
          RETURNING id
        `) as any[];
        acoesNaRodada++;
        jaFeitas.add(`${c.id}|${promo.id}`);

        if (robo.modo === "autonomo") {
          const r = await executarAcao(ins[0].id as number, tk.accessToken);
          if (r.ok) resumo.executadas++;
          else resumo.erros++;
        } else {
          resumo.propostas++;
        }
      }
    }

    await sql`UPDATE robo_execucoes SET terminou_em = now(), resumo = ${JSON.stringify(resumo)}::jsonb WHERE id = ${execId}`;
    await sql`UPDATE robos SET ultima_execucao = now(), ultimo_resumo = ${JSON.stringify(resumo)}::jsonb WHERE slug = ${SLUG}`;
    return { ok: true, resumo };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sql`UPDATE robo_execucoes SET terminou_em = now(), erro = ${msg} WHERE id = ${execId}`;
    await sql`UPDATE robos SET ultima_execucao = now(), ultimo_resumo = ${JSON.stringify({ erro: msg })}::jsonb WHERE slug = ${SLUG}`;
    return { ok: false, motivo: msg };
  }
}

// Executa de verdade uma acao (autonomo, ou aprovacao manual de uma proposta).
export async function executarAcao(
  id: number,
  tokenOpcional?: string
): Promise<{ ok: boolean; erro?: string }> {
  const rows = (await sql`SELECT * FROM robo_acoes WHERE id = ${id}`) as AcaoRow[];
  const a = rows[0];
  if (!a) return { ok: false, erro: "Ação não encontrada" };
  if (a.status !== "proposta") return { ok: false, erro: `Ação já está ${a.status}` };

  let token = tokenOpcional;
  if (!token) {
    const tk = await getValidMLAccessToken();
    if (!tk) return { ok: false, erro: "ML desconectado" };
    token = tk.accessToken;
  }
  const body: Record<string, unknown> = {
    promotion_id: a.promocao_id,
    promotion_type: a.promocao_tipo,
    deal_price: Number(a.preco_proposto),
  };
  const r = await mlFetch(`/seller-promotions/items/${a.alvo}?app_version=v2`, token, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (r.status >= 200 && r.status < 300) {
    const desfazer = {
      method: "DELETE",
      path: `/seller-promotions/items/${a.alvo}?promotion_id=${a.promocao_id}&promotion_type=${a.promocao_tipo}&app_version=v2`,
    };
    await sql`
      UPDATE robo_acoes SET status = 'executada', decidido_em = now(), desfazer = ${JSON.stringify(desfazer)}::jsonb,
        detalhes = COALESCE(detalhes, '{}'::jsonb) || ${JSON.stringify({ resposta_ml: r.json })}::jsonb
      WHERE id = ${id}
    `;
    return { ok: true };
  }
  const erro = `ML HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 300)}`;
  await sql`
    UPDATE robo_acoes SET status = 'erro', decidido_em = now(),
      detalhes = COALESCE(detalhes, '{}'::jsonb) || ${JSON.stringify({ erro })}::jsonb
    WHERE id = ${id}
  `;
  return { ok: false, erro };
}

export async function recusarAcao(id: number) {
  await sql`UPDATE robo_acoes SET status = 'recusada', decidido_em = now() WHERE id = ${id} AND status = 'proposta'`;
}

// Desfaz uma entrada feita pelo robo (so acoes 'executada' do proprio robo).
export async function desfazerAcao(id: number): Promise<{ ok: boolean; erro?: string }> {
  const rows = (await sql`SELECT * FROM robo_acoes WHERE id = ${id}`) as AcaoRow[];
  const a = rows[0];
  if (!a || a.status !== "executada" || !a.desfazer) return { ok: false, erro: "Nada para desfazer" };
  const tk = await getValidMLAccessToken();
  if (!tk) return { ok: false, erro: "ML desconectado" };
  const d = a.desfazer as { method: string; path: string };
  const r = await mlFetch(d.path, tk.accessToken, { method: d.method });
  if (r.status >= 200 && r.status < 300) {
    await sql`UPDATE robo_acoes SET status = 'desfeita', decidido_em = now() WHERE id = ${id}`;
    return { ok: true };
  }
  return { ok: false, erro: `ML HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 300)}` };
}
