/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { todaySP } from "@/lib/date";
import { dataMinimaViavel, janelaAprendida, maquinasAtivas } from "@/lib/capacidade";
import { getValidMLAccessToken } from "@/lib/ml-auth";
import { GET as getEnvios } from "@/app/api/full/envios/route";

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

// Pré-agendamento do Full (09/12/2026):
//   planejado (pendente) -> pré-agendado (lote fechado, vai pro ML) -> confirmado (baixa de estoque)
// Aqui ficam: a previsão de quando o lote fica pronto (pela produção), o envio do plano
// para o ML pela API de inbound (POST /marketplace/fbm/inbounds) e o acompanhamento dele.
async function garantirColunas() {
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS pre_agendado_em TIMESTAMPTZ`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS ml_process_id TEXT`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS ml_inbound_id TEXT`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS ml_link TEXT`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS ml_status TEXT`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS ml_erro TEXT`;
  // 'manual' (você preenche no ML) ou 'robo' (o robô preenche); data_forcada = true quando você
  // escolheu a data em vez de usar a sugerida pela produção.
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS agendamento_modo TEXT`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS data_forcada BOOLEAN`;
  await sql`ALTER TABLE full_envios ADD COLUMN IF NOT EXISTS pronto_previsto DATE`;
}

async function mlFetch(path: string, token: string, init?: RequestInit) {
  const r = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  let json: any = null;
  try {
    json = await r.json();
  } catch {
    /* sem corpo */
  }
  return { status: r.status, json };
}

// user_product_id (UP) de cada SKU, lido dos anúncios ativos do ML.
async function upPorSku(token: string, userId: string | number): Promise<Map<string, { up: string; item: string }>> {
  const mapa = new Map<string, { up: string; item: string }>();
  const ids: string[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const r = await mlFetch(`/users/${userId}/items/search?status=active&limit=100&offset=${offset}`, token);
    if (r.status >= 400) break;
    const res: string[] = r.json?.results ?? [];
    ids.push(...res);
    if (res.length < 100) break;
  }
  const attrs = "id,user_product_id,seller_custom_field,variations,attributes";
  for (let i = 0; i < ids.length; i += 20) {
    const r = await mlFetch(`/items?ids=${ids.slice(i, i + 20).join(",")}&attributes=${attrs}`, token);
    if (!Array.isArray(r.json)) continue;
    for (const e of r.json) {
      const b = e?.body;
      if (!b?.id) continue;
      const doAttr = (a: any[] | undefined) => (a ?? []).find((x) => x?.id === "SELLER_SKU")?.value_name as string | undefined;
      const sku = b.seller_custom_field || doAttr(b.attributes);
      if (sku && b.user_product_id) mapa.set(norm(String(sku)), { up: String(b.user_product_id), item: b.id });
      for (const v of b.variations ?? []) {
        const sv = v.seller_custom_field || doAttr(v.attributes);
        const up = v.user_product_id ?? b.user_product_id;
        if (sv && up) mapa.set(norm(String(sv)), { up: String(up), item: b.id });
      }
    }
  }
  return mapa;
}

// Lista de itens do plano: um por SKU (envios de grupos compostos repetem o mesmo SKU/quantidade).
function itensDoPlano(envios: any[]) {
  const porChave = new Map<string, { sku: string; quantidade: number; ids: number[] }>();
  for (const e of envios) {
    const chave = e.grupoId ? `g:${e.grupoId}` : `i:${e.id}`;
    const ja = porChave.get(chave);
    if (ja) ja.ids.push(e.id);
    else porChave.set(chave, { sku: e.sku, quantidade: Number(e.quantidade), ids: [e.id] });
  }
  const out = Array.from(porChave.values());
  // soma SKUs repetidos em linhas diferentes
  const soma = new Map<string, { sku: string; quantidade: number; ids: number[] }>();
  for (const o of out) {
    const k = norm(o.sku);
    const ja = soma.get(k);
    if (ja) {
      ja.quantidade += o.quantidade;
      ja.ids.push(...o.ids);
    } else soma.set(k, { ...o });
  }
  return Array.from(soma.values());
}

async function carregarPlanejados() {
  const resp = await getEnvios();
  const todos = (await resp.json()) as any[];
  return todos.filter((e) => e.status === "pendente");
}

export async function GET() {
  await garantirColunas();
  const [pend, janela, maq] = await Promise.all([carregarPlanejados(), janelaAprendida(), maquinasAtivas()]);
  const hoje = todaySP();
  const meta = (await sql`
    SELECT id, pre_agendado_em, ml_process_id, ml_inbound_id, ml_link, ml_status, ml_erro,
           agendamento_modo, data_forcada, pronto_previsto
    FROM full_envios WHERE status = 'pendente'
  `) as any[];
  const modo = (meta.find((m) => m.agendamento_modo)?.agendamento_modo as string | undefined) ?? null;
  const dataForcada = meta.some((m) => m.data_forcada);
  const metaPorId = new Map(meta.map((m) => [m.id as number, m]));

  // horas por placa (sem repetir a mesma placa em vários envios)
  const horasPorPlaca = new Map<number, number>();
  const faltaPorPlaca = new Map<number, number>();
  for (const e of pend) {
    horasPorPlaca.set(e.placaId, Number(e.horasNecessarias ?? 0));
    faltaPorPlaca.set(e.placaId, Number(e.faltantePlaca ?? 0));
  }
  const horasTotais = Array.from(horasPorPlaca.values()).reduce((a, b) => a + b, 0);
  const pronto = pend.length ? dataMinimaViavel(horasTotais, hoje, maq, janela) : null;
  let previsaoEnvio: string | null = null;
  if (pronto) {
    const d = new Date(`${pronto}T12:00:00-03:00`);
    d.setDate(d.getDate() + 1); // +1 dia p/ embalar, etiquetar e agendar
    previsaoEnvio = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const limites = pend.map((e) => String(e.dataLimite)).sort();
  const dataLimite = limites[0] ?? null;

  const itens = itensDoPlano(pend).map((it) => {
    const m = metaPorId.get(it.ids[0]);
    return {
      sku: it.sku,
      quantidade: it.quantidade,
      ids: it.ids,
      preAgendado: !!m?.pre_agendado_em,
    };
  });
  const primeiro = meta.find((m) => m.ml_process_id) ?? null;
  return NextResponse.json({
    hoje,
    modo,
    dataForcada,
    itens,
    totalUnidades: itens.reduce((a, i) => a + i.quantidade, 0),
    preAgendado: itens.length > 0 && itens.every((i) => i.preAgendado),
    placasAProduzir: Array.from(faltaPorPlaca.values()).filter((v) => v > 0).length,
    pecasAProduzir: Array.from(faltaPorPlaca.values()).reduce((a, b) => a + b, 0),
    horasTotais: Math.round(horasTotais * 10) / 10,
    maquinasConsideradas: maq,
    previsaoPronto: pronto,
    previsaoEnvio,
    dataLimite,
    noPrazo: previsaoEnvio && dataLimite ? previsaoEnvio <= dataLimite : null,
    ml: primeiro
      ? {
          processId: primeiro.ml_process_id,
          inboundId: primeiro.ml_inbound_id,
          link: primeiro.ml_link,
          status: primeiro.ml_status,
          erro: primeiro.ml_erro,
        }
      : null,
  });
}

export async function POST(request: NextRequest) {
  await garantirColunas();
  const body = (await request.json().catch(() => ({}))) as { acao?: string; [k: string]: unknown };
  const acao = body.acao;

  if (acao === "definir-modo") {
    const b = body as { modo?: string; dataForcada?: boolean; prontoPrevisto?: string | null };
    const modo = b.modo === "robo" ? "robo" : "manual";
    const pronto = b.prontoPrevisto && /^\d{4}-\d{2}-\d{2}$/.test(b.prontoPrevisto) ? b.prontoPrevisto : null;
    await sql`
      UPDATE full_envios
      SET agendamento_modo = ${modo}, data_forcada = ${!!b.dataForcada}, pronto_previsto = ${pronto}
      WHERE status = 'pendente' AND agendamento_modo IS NULL
    `;
    return NextResponse.json({ ok: true });
  }

  if (acao === "pre-agendar" || acao === "desfazer-pre-agendamento") {
    if (acao === "pre-agendar") {
      await sql`UPDATE full_envios SET pre_agendado_em = now() WHERE status = 'pendente' AND pre_agendado_em IS NULL`;
    } else {
      await sql`
        UPDATE full_envios
        SET pre_agendado_em = NULL, ml_process_id = NULL, ml_inbound_id = NULL, ml_link = NULL, ml_status = NULL, ml_erro = NULL
        WHERE status = 'pendente'
      `;
    }
    return NextResponse.json({ ok: true });
  }

  const tk = await getValidMLAccessToken();
  if (!tk) return NextResponse.json({ ok: false, erro: "ML desconectado" }, { status: 400 });

  // Teste seguro: manda um UP inexistente. Não cria nada; só revela se a conta tem acesso à API.
  if (acao === "testar-api") {
    const r = await mlFetch("/marketplace/fbm/inbounds", tk.accessToken, {
      method: "POST",
      body: JSON.stringify({ items: [{ user_product_id: "MLB0", quantity: 1 }] }),
    });
    const liberado = r.status === 202 || r.status === 422 || (r.status === 400 && !/unauthorized|site_mismatch/i.test(JSON.stringify(r.json)));
    return NextResponse.json({ ok: true, liberado, status: r.status, resposta: r.json });
  }

  if (acao === "subir-ml") {
    const pend = await carregarPlanejados();
    if (!pend.length) return NextResponse.json({ ok: false, erro: "Nenhum envio planejado." }, { status: 400 });
    const itens = itensDoPlano(pend);
    const ups = await upPorSku(tk.accessToken, tk.userId);
    const semUp = itens.filter((i) => !ups.has(norm(i.sku)));
    if (semUp.length) {
      return NextResponse.json(
        { ok: false, erro: `Sem anúncio ativo (user_product_id) no ML para: ${semUp.map((i) => i.sku).join(", ")}` },
        { status: 400 }
      );
    }
    // mesmo UP em SKUs diferentes: soma
    const porUp = new Map<string, number>();
    for (const i of itens) {
      const up = ups.get(norm(i.sku))!.up;
      porUp.set(up, (porUp.get(up) ?? 0) + i.quantidade);
    }
    const payload = { items: Array.from(porUp.entries()).map(([user_product_id, quantity]) => ({ user_product_id, quantity })) };
    const r = await mlFetch("/marketplace/fbm/inbounds", tk.accessToken, { method: "POST", body: JSON.stringify(payload) });
    if (r.status !== 202 && r.status !== 200) {
      const erro = `ML HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 300)}`;
      await sql`UPDATE full_envios SET ml_status = 'erro', ml_erro = ${erro} WHERE status = 'pendente'`;
      return NextResponse.json({ ok: false, erro, status: r.status, resposta: r.json });
    }
    const pid = String(r.json?.process_id ?? "");
    await sql`
      UPDATE full_envios
      SET ml_process_id = ${pid}, ml_status = 'pending', ml_erro = NULL, pre_agendado_em = COALESCE(pre_agendado_em, now())
      WHERE status = 'pendente'
    `;
    return NextResponse.json({ ok: true, processId: pid, itens: payload.items.length });
  }

  if (acao === "status-ml") {
    const rows = (await sql`SELECT ml_process_id FROM full_envios WHERE status = 'pendente' AND ml_process_id IS NOT NULL LIMIT 1`) as any[];
    const pid = rows[0]?.ml_process_id as string | undefined;
    if (!pid) return NextResponse.json({ ok: false, erro: "Nenhum processo enviado ao ML." }, { status: 400 });
    const r = await mlFetch(`/marketplace/fbm/inbounds/process/${pid}`, tk.accessToken);
    const st = String(r.json?.status ?? r.json?.process?.status ?? "").toLowerCase();
    const inbound = r.json?.inbound_id != null ? String(r.json.inbound_id) : null;
    const link = r.json?.links?.self ?? null;
    let erro: string | null = null;
    if (st === "fail" || st === "failed") {
      erro = JSON.stringify(r.json?.invalid_items ?? r.json?.errors ?? r.json?.process?.errors ?? r.json).slice(0, 400);
    }
    await sql`
      UPDATE full_envios
      SET ml_status = ${st || "desconhecido"}, ml_inbound_id = ${inbound}, ml_link = ${link}, ml_erro = ${erro}
      WHERE status = 'pendente' AND ml_process_id = ${pid}
    `;
    return NextResponse.json({ ok: true, status: st, inboundId: inbound, link, erro });
  }

  return NextResponse.json({ ok: false, erro: "acao inválida" }, { status: 400 });
}
