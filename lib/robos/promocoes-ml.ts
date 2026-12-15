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
// Regras (definidas pelo Guilherme; ultima revisao 09/12/2026):
// - Preco precificado = "Preco ML" do SKU na aba Precificacao. E o TETO: o robo nunca
//   propoe preco acima dele.
// - Preco a anunciar = o preco que o Guilherme quer na promocao (robo_promo_limites.preco_min).
//   Sem ele, vale o preco precificado. PRIORIDADE 1: entrar exatamente nesse preco.
// - Se o ML nao aceitar esse preco (exige desconto maior), o robo desce SO o necessario
//   para o ML aceitar, ate o desconto maximo permitido (% abaixo do preco a anunciar).
//   O % vale para todos (config desconto_max_pct) e pode ser trocado por SKU
//   (robo_promo_limites.desc_max_pct). Se o ML exigir mais que o % liberado, ignora.
// - Se o ML exigir preco MAIS ALTO que o anunciado, sobe so ate o teto (precificado).
// - Piso absoluto de margem (piso_margem_pct): nunca entra com margem abaixo disso.
// - Nunca sai de promocao, nao exclui/pausa anuncio, nao muda preco cheio.
// - Rebate/reducao de tarifa so entra no calculo quando a promocao e de reducao de
//   tarifa (nome contem "tarifa") -- caso contrario fica zerado (conservador).
//
// Modo 'simulacao': grava propostas em robo_acoes; voce aprova na aba Robos.
// Modo 'autonomo': executa sozinho as que passam nas travas (com como desfazer).

const API = "https://api.mercadolibre.com";
const SLUG = "promocoes-ml";
const ORCAMENTO_MS = 42_000;
// Tipos em que o ML oferece um preço próprio por anúncio (candidato traz "price" e "offer_id").
const OFERTA_PRECO_ML = new Set(["UNHEALTHY_STOCK", "SMART", "PRICE_MATCHING", "PRE_NEGOTIATED", "MARKETPLACE_CAMPAIGN"]);

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .trim();
}

// Equivalência "SKU do anúncio no ML" -> "SKU na Precificação" (quando o nome difere).
// Chaves e valores comparados normalizados (sem acento/caixa).
const ALIAS_SKU_ML: Record<string, string> = {
  "KIT SUPORTE SECADOR E CHAPINHA PRETO": "SUPORTE 4 EM 1 SECADOR CHAPINHA PRETO",
  "KIT SUPORTE SECADOR E CHAPINHA BRANCO": "SUPORTE 4 EM 1 SECADOR CHAPINHA BRANCO",
  "KIT 2 GANCHOS GUARDA SOL PRETO": "Kit 2 Gancho Guarda Sol Preto",
  "KIT 2 GANCHOS GUARDA SOL BRANCO": "Kit 2 Gancho Guarda Sol Branco",
  "KIT 2 GANCHOS GUARDA SOL VERMELHO": "Kit 2 Gancho Guarda Sol Vermelho",
  "GANCHO GUARDA SOL BRANCO": "Kit 2 Gancho Guarda Sol Branco",
  "KIT 3 SUPORTE CONTROLE TV CINZA": "KIT 3 SUPORTE CONTROLE TV SEM PARAFUSO PRETO",
};
const ALIAS_NORM = new Map<string, string>(Object.entries(ALIAS_SKU_ML).map(([k, v]) => [norm(k), v]));
function resolverSku(s: string): string {
  return ALIAS_NORM.get(norm(s)) ?? s;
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
async function skusDosItens(
  ids: string[],
  token: string
): Promise<Map<string, { titulo: string; skus: string[]; erro?: number }>> {
  const out = new Map<string, { titulo: string; skus: string[]; erro?: number }>();
  const ATTR = "id,title,seller_custom_field,variations,attributes";
  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    let itens: any[] = [];
    const r = await mlFetch(`/items?ids=${lote.join(",")}&attributes=${ATTR}`, token);
    if (Array.isArray(r.json) && r.status < 400) {
      itens = r.json;
    } else {
      // O multiget falha o lote inteiro (ex.: 403) se 1 anuncio nao puder ser lido; busca um a um.
      const us = await Promise.all(lote.map((id) => mlFetch(`/items/${id}?attributes=${ATTR}`, token)));
      us.forEach((u, k) => {
        if (u.status < 400 && u.json?.id) itens.push({ code: 200, body: u.json });
        else out.set(lote[k], { titulo: "", skus: [], erro: u.status || 0 });
      });
    }
    for (const e of itens) {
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
  detalheIgnorados?: { motivo: string; item: string; promo: string; skus: string[] }[];
  parcial: boolean;
  amostraApi?: unknown;
}

function contar(m: Record<string, number>, chave: string) {
  m[chave] = (m[chave] ?? 0) + 1;
}

const brl2 = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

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
  const descMaxGlobal = Math.max(0, Number(cfgRobo.desconto_max_pct ?? 0) || 0);
  const descMaxRelampago = Math.max(0, Number(cfgRobo.desconto_max_relampago_pct ?? 0) || 0);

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
    detalheIgnorados: [],
    parcial: false,
  };

  try {
    const tk = await getValidMLAccessToken();
    if (!tk) throw new Error("ML desconectado");
    const [precos, cfgPreco] = await Promise.all([carregarPrecificacao(), carregarConfigPrecificacao()]);
    const limRows = (await sql`SELECT sku_norm, preco_min, preco_max, desc_max_pct, preco_relampago FROM robo_promo_limites`) as any[];
    const limites = new Map<string, { min: number | null; max: number | null; desc: number | null; rel: number | null }>(
      limRows.map((r) => [
        r.sku_norm as string,
        {
          min: r.preco_min != null ? Number(r.preco_min) : null,
          max: r.preco_max != null ? Number(r.preco_max) : null,
          desc: r.desc_max_pct != null ? Number(r.desc_max_pct) : null,
          rel: r.preco_relampago != null ? Number(r.preco_relampago) : null,
        },
      ])
    );

    const lp = await mlFetch(`/seller-promotions/users/${tk.userId}?app_version=v2`, tk.accessToken);
    if (lp.status >= 400) throw new Error(`ML promoções HTTP ${lp.status}: ${JSON.stringify(lp.json).slice(0, 200)}`);
    const promos: any[] = (lp.json?.results ?? []).filter((p: any) => ["started", "pending"].includes(p.status));
    resumo.promocoesLidas = promos.length;

    // Aviso de promoção nova: compara as promoções de agora com as já vistas (config.promos_conhecidas).
    // A primeira rodada só grava a base, sem avisar. As novas ficam em config.promos_novas até o usuário dispensar na tela.
    try {
      const cfgAtual = (robo.config ?? {}) as any;
      const conhecidasCfg: string[] | null = Array.isArray(cfgAtual.promos_conhecidas) ? cfgAtual.promos_conhecidas.map(String) : null;
      const novasAtuais: any[] = Array.isArray(cfgAtual.promos_novas) ? cfgAtual.promos_novas : [];
      let novasLista = novasAtuais;
      if (conhecidasCfg) {
        const conhecidas = new Set(conhecidasCfg);
        const achadas = promos
          .filter((p) => !conhecidas.has(String(p.id)))
          .map((p) => ({
            id: String(p.id),
            nome: String(p.name ?? p.id),
            tipo: String(p.type ?? ""),
            inicio: p.start_date ?? null,
            fim: p.finish_date ?? null,
            detectada_em: new Date().toISOString(),
          }));
        if (achadas.length) novasLista = [...novasAtuais, ...achadas];
      }
      const todas = Array.from(new Set([...(conhecidasCfg ?? []), ...promos.map((p) => String(p.id))])).slice(-500);
      await sql`UPDATE robos SET config = COALESCE(config, '{}'::jsonb) || ${JSON.stringify({ promos_conhecidas: todas, promos_novas: novasLista })}::jsonb WHERE slug = ${SLUG}`;
    } catch {
      // o aviso é só informativo; nunca derruba a rodada
    }

    const tratadas = (await sql`
      SELECT alvo, promocao_id, detalhes->>'ref_id' AS ref FROM robo_acoes
      WHERE robo_slug = ${SLUG}
        AND ((status IN ('proposta','executada','recusada') AND criado_em > now() - interval '7 days')
          OR (status = 'erro' AND criado_em > now() - interval '12 hours'))
    `) as any[];
    // Oferta relâmpago tem vários horários por anúncio (cada um com seu ref_id): a chave inclui o horário.
    const chaveFeita = (alvo: string, promoId: string, ref: string | null | undefined) => `${alvo}|${promoId}|${ref ?? ""}`;
    const jaFeitas = new Set(tratadas.map((r) => chaveFeita(r.alvo, String(r.promocao_id), r.ref)));

    // Sem limite de ações por rodada: o robô processa tudo e só para pelo tempo da função
    // (resumo.parcial = true). A tela repete a rodada sozinha até terminar.
    // Execuções no ML (modo autônomo) saem em lotes paralelos para caber no tempo.
    const fila: number[] = [];
    const descarregar = async () => {
      while (fila.length) {
        const lote = fila.splice(0, 6);
        const rs = await Promise.all(lote.map((id) => executarAcao(id, tk.accessToken)));
        for (const r of rs) {
          if (r.ok) resumo.executadas++;
          else if (r.pulada) contar(resumo.ignorados, "já está em outra oferta relâmpago");
          else resumo.erros++;
        }
      }
    };

    // Modo autônomo: propostas antigas (feitas em Simulação) ainda pendentes também são executadas.
    if (robo.modo === "autonomo") {
      const pend = (await sql`SELECT id FROM robo_acoes WHERE robo_slug = ${SLUG} AND status = 'proposta' ORDER BY id`) as any[];
      const ids = pend.map((r) => Number(r.id));
      while (ids.length) {
        if (Date.now() - inicio > ORCAMENTO_MS) {
          resumo.parcial = true;
          break;
        }
        fila.push(...ids.splice(0, 6));
        await descarregar();
      }
    }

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
        if (Date.now() - inicio > ORCAMENTO_MS) {
          resumo.parcial = true;
          break;
        }
        const refHorario = promo.type === "LIGHTNING" ? (c.ref_id ?? null) : null;
        const ignorar = (motivo: string) => {
          contar(resumo.ignorados, motivo);
          if ((resumo.detalheIgnorados?.length ?? 0) < 150)
            resumo.detalheIgnorados!.push({
              motivo,
              item: String(c.id),
              promo: String(promo.name ?? promo.id),
              skus: skusPorItem.get(c.id)?.skus ?? [],
            });
        };
        if (jaFeitas.has(chaveFeita(c.id, String(promo.id), refHorario))) {
          resumo.jaTratados++;
          continue;
        }
        const info = skusPorItem.get(c.id);
        if (info?.erro) {
          ignorar( `anúncio ilegível na API do ML (HTTP ${info.erro})`);
          continue;
        }
        if (!info || !info.skus.length) {
          ignorar( "anúncio sem SKU");
          continue;
        }
        const skusEf = info.skus.map(resolverSku);
        const linhas = skusEf.map((s) => precos.get(norm(s)));
        if (linhas.some((l) => !l)) {
          ignorar( "SKU sem Preço ML na Precificação");
          continue;
        }
        const ls = linhas as LinhaPreco[];

        const cheio = Number(c.original_price ?? c.price ?? 0);
        if (cheio > 0 && Math.max(...ls.map((l) => l.precoML)) >= cheio) {
          ignorar( "Preço ML ≥ preço cheio (conferir cadastro)");
          continue;
        }
        const limCheio = cheio > 0 ? cheio - 0.01 : Infinity;
        const mlMin = c.min_discounted_price != null && Number(c.min_discounted_price) > 0 ? Number(c.min_discounted_price) : 0;
        const mlMax = c.max_discounted_price != null && Number(c.max_discounted_price) > 0 ? Number(c.max_discounted_price) : Infinity;

        // Por SKU: preço a anunciar (T), teto (precificado, ou o máximo do SKU se menor)
        // e piso (T menos o desconto máximo permitido). Preço único por anúncio:
        // T = maior alvo; teto = maior teto; piso = maior piso (o mais exigente).
        let alvoT = 0;
        let teto = 0;
        let piso = 0;
        let descUsado = 0;
        for (let i = 0; i < ls.length; i++) {
          const l = ls[i];
          const lim = limites.get(norm(skusEf[i]));
          const tetoI = Math.min(l.precoML, lim?.max ?? Infinity);
          // Em oferta relâmpago, vale o "Preço relâmpago" do SKU (se preenchido); senão o Preço a anunciar.
          const relI = promo.type === "LIGHTNING" && lim?.rel != null ? lim.rel : null;
          const tI = Math.min(relI ?? lim?.min ?? l.precoML, tetoI);
          const descBase = lim?.desc != null ? lim.desc : descMaxGlobal;
          const descI = promo.type === "LIGHTNING" ? Math.max(descBase, descMaxRelampago) : descBase;
          const pisoI = tI * (1 - descI / 100);
          alvoT = Math.max(alvoT, tI);
          teto = Math.max(teto, tetoI);
          if (pisoI > piso) {
            piso = pisoI;
            descUsado = descI;
          }
        }
        teto = Math.min(teto, limCheio);
        alvoT = Math.min(alvoT, teto);
        piso = Math.min(piso, alvoT);
        if (!(alvoT > 0)) {
          ignorar( "Preço ML ≥ preço cheio (conferir cadastro)");
          continue;
        }

        const tol = 0.005;
        if (mlMin > teto + tol) {
          ignorar( "ML exige preço acima do seu teto (precificado)");
          continue;
        }
        if (mlMax < mlMin - tol) {
          ignorar( "faixa do ML inconsistente");
          continue;
        }

        // 1) preço a anunciar; 2) se o ML exige desconto maior, desce só o necessário;
        // 3) se o ML exige preço maior, sobe só o necessário (até o teto).
        let preco = alvoT;
        let nivel: "alvo" | "desconto" | "sobe" = "alvo";
        if (preco > mlMax + tol) {
          preco = Math.floor(mlMax * 100 + 1e-6) / 100;
          nivel = "desconto";
        }
        if (preco < mlMin - tol) {
          preco = Math.ceil(mlMin * 100 - 1e-6) / 100;
          nivel = "sobe";
        }
        preco = Math.round(preco * 100) / 100;

        if (preco < piso - tol) {
          ignorar( "ML exige desconto acima do % liberado");
          continue;
        }

        // Piso absoluto de margem (segurança); o desconto em si já foi liberado por você.
        let pior = Infinity;
        let refDoPior = 0;
        let abaixoPiso: string | null = null;
        for (const l of ls) {
          const rebate = reduzTarifa ? Number(l.p.rebateML ?? 0) : 0;
          const nova = margemNoPreco(l, preco, cfgPreco, rebate);
          if (nova < pior) {
            pior = nova;
            refDoPior = l.margemRef;
          }
          if (nova < cfgRobo.piso_margem_pct) {
            abaixoPiso = `margem ${nova.toFixed(1)}% < piso ${cfgRobo.piso_margem_pct}% (SKU ${l.sku})`;
          }
        }
        if (abaixoPiso) {
          ignorar( "margem abaixo do piso absoluto");
          continue;
        }

        // Promoções de preço definido pelo ML (ex.: Acelere suas vendas do Full): o preço que vale é o
        // da regra do robô; se o ML não aceitar, só cai para o preço do ML se ele respeitar o piso e a margem.
        let precoFallback: number | null = null;
        if (OFERTA_PRECO_ML.has(promo.type) && Number(c.price) > 0) {
          const pf = Math.round(Number(c.price) * 100) / 100;
          if (pf >= piso - tol && pf <= teto + tol) {
            const mf = Math.min(
              ...ls.map((l) => margemNoPreco(l, pf, cfgPreco, reduzTarifa ? Number(l.p.rebateML ?? 0) : 0))
            );
            if (mf >= cfgRobo.piso_margem_pct) precoFallback = pf;
          }
        }

        const descAplicado = alvoT > 0 ? (1 - preco / alvoT) * 100 : 0;
        const detalhes = {
          origem: "robo",
          promo_inicio: promo.type === "LIGHTNING" ? (c.start_date ?? promo.start_date ?? null) : (promo.start_date ?? null),
          promo_fim: promo.type === "LIGHTNING" ? (c.finish_date ?? promo.finish_date ?? null) : (promo.finish_date ?? null),
          ref_id: refHorario,
          horario: promo.type === "LIGHTNING" ? { inicio: c.start_date ?? null, fim: c.finish_date ?? null } : null,
          offer_id: c.offer_id ?? null,
          preco_ml_oferecido: c.price != null ? Number(c.price) : null,
          preco_fallback: precoFallback,
          preco_cheio: cheio,
          preco_anunciar: alvoT,
          teto_precificado: teto,
          piso_desconto: piso,
          desconto_max_pct: descUsado,
          desconto_aplicado_pct: Math.round(descAplicado * 100) / 100,
          nivel,
          faixa_ml: { min: mlMin || null, max: Number.isFinite(mlMax) ? mlMax : null },
          skus: info.skus,
          reduz_tarifa: reduzTarifa,
          meli_percentage: c.meli_percentage ?? null,
        };
        const margTxt = `margem ${pior.toFixed(1)}% (ref. ${refDoPior.toFixed(1)}%)`;
        const motivo =
          nivel === "alvo"
            ? `Entra no preço a anunciar (${brl2(preco)}); ${margTxt}`
            : nivel === "desconto"
              ? `ML não aceitou ${brl2(alvoT)}; entra em ${brl2(preco)} (−${descAplicado.toFixed(1)}%, dentro do máx. de ${descUsado}%); ${margTxt}`
              : `ML exigiu preço maior que ${brl2(alvoT)}; entra em ${brl2(preco)} (até o teto ${brl2(teto)}); ${margTxt}`;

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
        jaFeitas.add(chaveFeita(c.id, String(promo.id), refHorario));

        if (robo.modo === "autonomo") {
          fila.push(ins[0].id as number);
          if (fila.length >= 6) await descarregar();
        } else {
          resumo.propostas++;
        }
      }
      await descarregar();
    }
    await descarregar();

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
): Promise<{ ok: boolean; erro?: string; pulada?: boolean }> {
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
  const det = (a.detalhes ?? {}) as any;
  if (det.offer_id) body.offer_id = det.offer_id;
  let r = await mlFetch(`/seller-promotions/items/${a.alvo}?app_version=v2`, token, {
    method: "POST",
    body: JSON.stringify(body),
  });
  // Promoção de preço definido pelo ML: se não aceitou o preço do robô, tenta o preço do ML (só se passou piso e margem).
  if ((r.status < 200 || r.status >= 300) && det.offer_id && det.preco_fallback) {
    const { deal_price: _dp, ...semPreco } = body;
    void _dp;
    const r2 = await mlFetch(`/seller-promotions/items/${a.alvo}?app_version=v2`, token, {
      method: "POST",
      body: JSON.stringify(semPreco),
    });
    if (r2.status >= 200 && r2.status < 300) {
      await sql`UPDATE robo_acoes SET preco_proposto = ${Number(det.preco_fallback)} WHERE id = ${id}`;
      r = r2;
    }
  }
  // Oferta relampago exige estoque da oferta dentro de uma faixa ("Stock must be between X and Y"): reenvia com o maximo da faixa.
  if (r.status === 400) {
    const m = /[Ss]tock must be between (\d+) and (\d+)/.exec(JSON.stringify(r.json ?? ""));
    if (m) {
      r = await mlFetch(`/seller-promotions/items/${a.alvo}?app_version=v2`, token, {
        method: "POST",
        body: JSON.stringify({ ...body, stock: Number(m[2]) }),
      });
    }
  }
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
  // Relâmpago com vários horários: se o ML diz que "já existe", reenvia indicando o horário (ref_id) escolhido.
  if (r.status === 400 && det.ref_id && /OFFER_ALREADY_EXISTS/.test(JSON.stringify(r.json ?? ""))) {
    for (const extra of [{ offer_id: det.ref_id }, { ref_id: det.ref_id }]) {
      const r3 = await mlFetch(`/seller-promotions/items/${a.alvo}?app_version=v2`, token, {
        method: "POST",
        body: JSON.stringify({ ...body, ...extra }),
      });
      if (r3.status >= 200 && r3.status < 300) {
        const desfazer2 = {
          method: "DELETE",
          path: `/seller-promotions/items/${a.alvo}?promotion_id=${a.promocao_id}&promotion_type=${a.promocao_tipo}&app_version=v2`,
        };
        await sql`
          UPDATE robo_acoes SET status = 'executada', decidido_em = now(), desfazer = ${JSON.stringify(desfazer2)}::jsonb,
            detalhes = COALESCE(detalhes, '{}'::jsonb) || ${JSON.stringify({ resposta_ml: r3.json, horario_enviado_como: Object.keys(extra)[0] })}::jsonb
          WHERE id = ${id}
        `;
        return { ok: true };
      }
    }
  }
  // Anúncio que já está em outra oferta relâmpago: não é erro, só pula (fica como "recusada").
  if (r.status === 400 && /OFFER_ALREADY_EXISTS/.test(JSON.stringify(r.json ?? ""))) {
    await sql`
      UPDATE robo_acoes SET status = 'recusada', decidido_em = now(),
        motivo = ${"Pulado: o anúncio já está em outra oferta relâmpago"},
        detalhes = COALESCE(detalhes, '{}'::jsonb) || ${JSON.stringify({ pulado: "OFFER_ALREADY_EXISTS" })}::jsonb
      WHERE id = ${id}
    `;
    return { ok: false, erro, pulada: true };
  }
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
