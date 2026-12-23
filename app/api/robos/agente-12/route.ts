import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";

// Fila de pedidos para o agente 12 (Precificador de Promoção). Protegida pela sessão (middleware).
// GET   -> pedido aberto (pendente primeiro, depois em_andamento; o mais antigo de cada) + últimos 10 pedidos.
// PATCH -> { id, status: 'em_andamento' | 'concluido', resumo? }
export async function GET(request: NextRequest) {
  await ensureRobosTables();
  // Sinal de vida: o laço do agente 12 chama GET ?hb=1 a cada 60 s.
  await sql`CREATE TABLE IF NOT EXISTS robo_agente_heartbeat (agente TEXT PRIMARY KEY, ultimo_contato TIMESTAMPTZ NOT NULL)`;
  if (new URL(request.url).searchParams.get("hb") === "1") {
    await sql`INSERT INTO robo_agente_heartbeat (agente, ultimo_contato) VALUES ('agente-12', now())
              ON CONFLICT (agente) DO UPDATE SET ultimo_contato = now()`;
  }
  const hb = (await sql`SELECT ultimo_contato FROM robo_agente_heartbeat WHERE agente = 'agente-12'`) as any[];
  const ultimoContato = hb[0]?.ultimo_contato ?? null;
  const aberto = (await sql`
    SELECT * FROM robo_pedidos_agente
    WHERE agente = 'agente-12' AND status IN ('pendente', 'em_andamento')
    ORDER BY (status = 'pendente') DESC, id ASC LIMIT 1
  `) as any[];
  const ultimos = await sql`
    SELECT * FROM robo_pedidos_agente WHERE agente = 'agente-12' ORDER BY id DESC LIMIT 10
  `;
  return NextResponse.json({ aberto: aberto[0] ?? null, ultimos, ultimo_contato: ultimoContato });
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
