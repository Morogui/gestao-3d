import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";

// Fila de pedidos para o agente 12 (Precificador de Promoção). Protegida pela sessão (middleware).
// GET   -> pedido aberto mais antigo (pendente/em_andamento) + últimos 10 pedidos.
// PATCH -> { id, status: 'em_andamento' | 'concluido', resumo? }
export async function GET() {
  await ensureRobosTables();
  const aberto = (await sql`
    SELECT * FROM robo_pedidos_agente
    WHERE agente = 'agente-12' AND status IN ('pendente', 'em_andamento')
    ORDER BY id ASC LIMIT 1
  `) as any[];
  const ultimos = await sql`
    SELECT * FROM robo_pedidos_agente WHERE agente = 'agente-12' ORDER BY id DESC LIMIT 10
  `;
  return NextResponse.json({ aberto: aberto[0] ?? null, ultimos });
}

export async function PATCH(request: NextRequest) {
  await ensureRobosTables();
  const body = (await request.json().catch(() => null)) as {
    id?: number;
    status?: string;
    resumo?: Record<string, unknown>;
  } | null;
  if (!body?.id || !body.status) return NextResponse.json({ error: "id e status obrigatórios" }, { status: 400 });
  if (!["em_andamento", "concluido"].includes(body.status)) {
    return NextResponse.json({ error: "status inválido" }, { status: 400 });
  }
  const resumo = body.resumo ? JSON.stringify(body.resumo) : null;
  if (body.status === "em_andamento") {
    await sql`
      UPDATE robo_pedidos_agente SET status = 'em_andamento', iniciado_em = COALESCE(iniciado_em, now())
      WHERE id = ${body.id} AND status IN ('pendente', 'em_andamento')
    `;
  } else {
    await sql`
      UPDATE robo_pedidos_agente SET status = 'concluido', concluido_em = now(),
        resumo = COALESCE(${resumo}::jsonb, resumo)
      WHERE id = ${body.id}
    `;
  }
  return NextResponse.json({ ok: true });
}
