import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import {
  ACOES,
  PLATAFORMAS,
  RECLAMACOES,
  type Devolucao,
  garantirTabelaDevolucoes,
  limparPlacas,
  num,
  sincronizarEstoqueDevolucao,
  texto,
} from "@/lib/devolucoes";

export const dynamic = "force-dynamic";

function mesAtualSP(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
}

function custo(d: Devolucao): number {
  return Number(d.reembolso) + Number(d.frete_devolucao) + Number(d.produto_perdido) - Number(d.ressarcimento);
}

// GET ?mes=AAAA-MM (padrao: mes atual) ou ?mes=todos
export async function GET(req: NextRequest) {
  await garantirTabelaDevolucoes();
  const mesParam = req.nextUrl.searchParams.get("mes") || mesAtualSP();
  const todos = mesParam === "todos";
  const mes = /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : mesAtualSP();
  const ini = `${mes}-01`;

  const lista = (todos
    ? await sql`SELECT * FROM devolucoes ORDER BY data_recebimento DESC, id DESC`
    : await sql`
        SELECT * FROM devolucoes
        WHERE data_recebimento >= ${ini}::date
          AND data_recebimento < (${ini}::date + INTERVAL '1 month')
        ORDER BY data_recebimento DESC, id DESC`) as Devolucao[];

  // pedidos vendidos no mesmo periodo (base do percentual), sem cancelados
  const pedidosRows = (todos
    ? await sql`
        SELECT plataforma, COUNT(*)::int AS pedidos FROM pedidos_cache
        WHERE (status IS NULL OR status NOT IN ('cancelled', 'invalidated'))
        GROUP BY plataforma`
    : await sql`
        SELECT plataforma, COUNT(*)::int AS pedidos FROM pedidos_cache
        WHERE data_criado >= ((${ini}::date)::timestamp AT TIME ZONE 'America/Sao_Paulo')
          AND data_criado < (((${ini}::date) + INTERVAL '1 month')::timestamp AT TIME ZONE 'America/Sao_Paulo')
          AND (status IS NULL OR status NOT IN ('cancelled', 'invalidated'))
        GROUP BY plataforma`) as { plataforma: string; pedidos: number }[];

  const abertas = (await sql`
    SELECT COUNT(*)::int AS n FROM devolucoes WHERE reclamacao = 'aberta'
  `) as { n: number }[];

  const porPlat: Record<string, { devolucoes: number; pedidos: number; pct: number | null; custo: number }> = {};
  for (const p of PLATAFORMAS) porPlat[p] = { devolucoes: 0, pedidos: 0, pct: null, custo: 0 };
  for (const r of pedidosRows) if (porPlat[r.plataforma]) porPlat[r.plataforma].pedidos = r.pedidos;
  let custoTotal = 0;
  let reembolsado = 0;
  const porSku: Record<string, { sku: string; n: number; custo: number }> = {};
  const porMotivo: Record<string, number> = {};
  for (const d of lista) {
    const c = custo(d);
    custoTotal += c;
    reembolsado += Number(d.reembolso);
    if (porPlat[d.plataforma]) {
      porPlat[d.plataforma].devolucoes += 1;
      porPlat[d.plataforma].custo += c;
    }
    const k = d.sku || d.produto || "sem SKU";
    porSku[k] = porSku[k] || { sku: k, n: 0, custo: 0 };
    porSku[k].n += 1;
    porSku[k].custo += c;
    const m = d.motivo || "sem motivo";
    porMotivo[m] = (porMotivo[m] || 0) + 1;
  }
  let totDev = 0;
  let totPed = 0;
  for (const p of PLATAFORMAS) {
    const x = porPlat[p];
    x.pct = x.pedidos > 0 ? (x.devolucoes / x.pedidos) * 100 : null;
    x.custo = Math.round(x.custo * 100) / 100;
    // TikTok ainda nao entra na base de pedidos: fica fora do percentual total
    if (x.pedidos > 0) {
      totDev += x.devolucoes;
      totPed += x.pedidos;
    }
  }

  return NextResponse.json({
    mes: todos ? "todos" : mes,
    devolucoes: lista,
    resumo: {
      total: lista.length,
      pctTotal: totPed > 0 ? (totDev / totPed) * 100 : null,
      pedidosBase: totPed,
      porPlataforma: porPlat,
      custoLiquido: Math.round(custoTotal * 100) / 100,
      reembolsado: Math.round(reembolsado * 100) / 100,
      reclamacoesAbertas: abertas[0]?.n ?? 0,
      topSkus: Object.values(porSku).sort((a, b) => b.n - a.n || b.custo - a.custo).slice(0, 8),
      motivos: Object.entries(porMotivo).sort((a, b) => b[1] - a[1]),
    },
  });
}

export async function POST(req: NextRequest) {
  const b = await req.json();
  const plataforma = String(b.plataforma || "");
  const acao = String(b.acao || "aguardando");
  const reclamacao = String(b.reclamacao || "nenhuma");
  if (!PLATAFORMAS.includes(plataforma)) return NextResponse.json({ error: "Informe a plataforma." }, { status: 400 });
  if (!ACOES.includes(acao)) return NextResponse.json({ error: "acao invalida" }, { status: 400 });
  if (!RECLAMACOES.includes(reclamacao)) return NextResponse.json({ error: "reclamacao invalida" }, { status: 400 });
  await garantirTabelaDevolucoes();
  const placas = limparPlacas(b.placas_estoque);
  const placaId = placas[0]?.placaId ?? null;
  const pecasTotal = placas.reduce((a, x) => a + x.pecas, 0);
  const rows = (await sql`
    INSERT INTO devolucoes (
      data_recebimento, plataforma, conta, pedido_id, sku, produto, qtd, motivo, estado,
      acao, placa_id, pecas_estoque, placas_estoque, reclamacao, reclamacao_numero,
      reembolso, frete_devolucao, produto_perdido, ressarcimento, valor_pedido, observacao
    ) VALUES (
      ${texto(b.data_recebimento) ?? new Date().toISOString().slice(0, 10)}::date,
      ${plataforma}, ${texto(b.conta)}, ${texto(b.pedido_id)}, ${texto(b.sku)}, ${texto(b.produto)},
      ${Math.max(1, Math.round(Number(b.qtd) || 1))}, ${texto(b.motivo)}, ${texto(b.estado)},
      ${acao}, ${placaId}, ${pecasTotal}, ${JSON.stringify(placas)}::jsonb,
      ${reclamacao}, ${texto(b.reclamacao_numero)},
      ${num(b.reembolso)}, ${num(b.frete_devolucao)}, ${num(b.produto_perdido)},
      ${num(b.ressarcimento)}, ${num(b.valor_pedido)}, ${texto(b.observacao)}
    ) RETURNING id
  `) as { id: number }[];
  await sincronizarEstoqueDevolucao(rows[0].id);
  return NextResponse.json({ ok: true, id: rows[0].id });
}
