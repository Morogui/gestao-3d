import { NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Mix de impressão dos últimos 30 dias por placa (pedido do Guilherme em
 * 2026-12-18): o custo unitário de um produto que roda na A1 e na A2L deve
 * ser a média ponderada pelo que realmente foi impresso em cada impressora.
 *
 * Peças impressas = quantidade_placas × peças da carga. Se a carga não
 * informou "pecas_por_placa_usada", usa as peças cadastradas da placa
 * (A2L na máquina "A2L…", A1 nas demais).
 * Só conta produção concluída. Somente leitura.
 */
export async function GET() {
  const rows = (await sql(
    `SELECT pr.placa_id,
            (m.nome ILIKE 'A2L%') AS a2l,
            SUM(
              pr.quantidade_placas::numeric *
              COALESCE(
                NULLIF(pr.pecas_por_placa_usada::numeric, 0),
                CASE WHEN m.nome ILIKE 'A2L%'
                     THEN COALESCE(NULLIF(pl.pecas_por_placa_a2l::numeric, 0), pl.pecas_por_placa::numeric)
                     ELSE pl.pecas_por_placa::numeric END
              )
            ) AS pecas
       FROM producoes pr
       JOIN machines m ON m.id = pr.machine_id
       JOIN placas pl ON pl.id = pr.placa_id
      WHERE pr.status = 'concluida'
        AND pr.concluido_em >= NOW() - INTERVAL '30 days'
      GROUP BY pr.placa_id, (m.nome ILIKE 'A2L%')`,
    []
  )) as { placa_id: number; a2l: boolean; pecas: string | number }[];

  const mix: Record<string, { a1: number; a2l: number }> = {};
  for (const r of rows) {
    const k = String(r.placa_id);
    if (!mix[k]) mix[k] = { a1: 0, a2l: 0 };
    const n = Number(r.pecas) || 0;
    if (r.a2l) mix[k].a2l += n;
    else mix[k].a1 += n;
  }
  return NextResponse.json({ dias: 30, mix });
}
