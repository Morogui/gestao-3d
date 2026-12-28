import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Altera o tempo por placa (horas) de uma produção em andamento.
export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "id inválido" }, { status: 400 });
  }
  const body = await req.json().catch(() => ({}));
  const horas = Number(body?.tempoPorPlacaUsadaHoras);
  if (!Number.isFinite(horas) || horas <= 0 || horas > 200) {
    return NextResponse.json(
      { error: "tempoPorPlacaUsadaHoras precisa ser > 0" },
      { status: 400 }
    );
  }
  await sql`ALTER TABLE producoes ADD COLUMN IF NOT EXISTS tempo_por_placa_usada_horas NUMERIC`;
  const upd = (await sql`
    UPDATE producoes
    SET tempo_por_placa_usada_horas = ${horas}
    WHERE id = ${id} AND status = 'em_andamento'
    RETURNING id
  `) as { id: number }[];
  if (upd.length === 0) {
    return NextResponse.json(
      { error: "produção não encontrada ou já encerrada" },
      { status: 404 }
    );
  }
  return NextResponse.json({ ok: true });
}
