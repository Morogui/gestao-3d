/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { todaySP } from "@/lib/date";
import { dataMinimaViavel, janelaAprendida, maquinasAtivas } from "@/lib/capacidade";

export const dynamic = "force-dynamic";

// Previsão do lote do Full ANTES de agendar (09/12/2026): dado o que você quer enviar
// (SKU/placas/quantidade), diz o que falta produzir, quantas horas de impressora isso toma
// e em que data o lote fica pronto. Considera estoque atual, o que já está em produção e
// o que já está planejado em outros envios pendentes (que disputam as mesmas máquinas).
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as {
    itens?: { placaIds: number[]; pecasPorUnidade: Record<string, number>; quantidade: number; sku?: string }[];
  };
  const itens = (body.itens ?? []).filter((i) => Number(i.quantidade) > 0 && Array.isArray(i.placaIds));
  if (!itens.length) return NextResponse.json({ ok: true, vazio: true });

  const hoje = todaySP();
  const necessarioLote = new Map<number, number>();
  for (const it of itens) {
    for (const pid of it.placaIds) {
      const mult = Number(it.pecasPorUnidade?.[String(pid)] ?? it.pecasPorUnidade?.[pid as any] ?? 1) || 1;
      necessarioLote.set(pid, (necessarioLote.get(pid) ?? 0) + Number(it.quantidade) * mult);
    }
  }
  const placaIds = Array.from(necessarioLote.keys());

  const pend = (await sql`
    SELECT placa_id, SUM(quantidade * COALESCE(pecas_por_unidade, 1))::int AS pecas
    FROM full_envios WHERE status = 'pendente' GROUP BY placa_id
  `) as { placa_id: number; pecas: number }[];
  const pendPorPlaca = new Map(pend.map((r) => [r.placa_id, Number(r.pecas)]));
  const todasPlacas = Array.from(new Set([...placaIds, ...pend.map((r) => r.placa_id)]));

  const info = (await sql`
    SELECT id, nome, pecas_por_placa, tempo_placa_horas FROM placas WHERE id = ANY(${todasPlacas})
  `) as any[];
  const infoPorId = new Map(info.map((r) => [r.id as number, r]));
  const est = (await sql`SELECT placa_id, quantidade_pecas FROM estoque_placas WHERE placa_id = ANY(${todasPlacas})`) as any[];
  const estPorPlaca = new Map(est.map((r) => [r.placa_id as number, Number(r.quantidade_pecas)]));
  const prod = (await sql`
    SELECT pr.placa_id, pr.quantidade_placas, pl.pecas_por_placa
    FROM producoes pr JOIN placas pl ON pl.id = pr.placa_id
    WHERE pr.status = 'em_andamento' AND pr.placa_id = ANY(${todasPlacas})
  `) as any[];
  const prodPorPlaca = new Map<number, number>();
  for (const r of prod) {
    prodPorPlaca.set(r.placa_id, (prodPorPlaca.get(r.placa_id) ?? 0) + Number(r.quantidade_placas) * Number(r.pecas_por_placa));
  }

  const [janela, maq] = await Promise.all([janelaAprendida(), maquinasAtivas()]);

  let horasTotais = 0;
  let pecasFaltam = 0;
  const detalhe = todasPlacas.map((pid) => {
    const i = infoPorId.get(pid);
    const necessario = (necessarioLote.get(pid) ?? 0) + (pendPorPlaca.get(pid) ?? 0);
    const disponivel = (estPorPlaca.get(pid) ?? 0) + (prodPorPlaca.get(pid) ?? 0);
    const falta = Math.max(0, necessario - disponivel);
    const placas = i && Number(i.pecas_por_placa) > 0 ? Math.ceil(falta / Number(i.pecas_por_placa)) : 0;
    const horas = placas * Number(i?.tempo_placa_horas ?? 0);
    horasTotais += horas;
    pecasFaltam += falta;
    return {
      placaId: pid,
      nome: i?.nome ?? `placa ${pid}`,
      necessario,
      estoque: estPorPlaca.get(pid) ?? 0,
      emProducao: prodPorPlaca.get(pid) ?? 0,
      falta,
      horas: Math.round(horas * 10) / 10,
      noLote: necessarioLote.has(pid),
    };
  });

  const pronto = dataMinimaViavel(horasTotais, hoje, maq, janela);
  let envio: string | null = null;
  if (pronto && horasTotais <= 0) {
    envio = hoje; // estoque já cobre: pode enviar hoje
  } else if (pronto) {
    const d = new Date(`${pronto}T12:00:00-03:00`);
    d.setDate(d.getDate() + 1);
    envio = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  return NextResponse.json({
    ok: true,
    hoje,
    pecasFaltam,
    horasTotais: Math.round(horasTotais * 10) / 10,
    maquinas: maq,
    prontoEm: pronto,
    envioSugerido: envio,
    jaPronto: pecasFaltam === 0,
    detalhe: detalhe.filter((d) => d.noLote).sort((a, b) => b.falta - a.falta),
  });
}
