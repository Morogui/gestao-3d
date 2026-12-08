import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureRobosTables } from "@/lib/robos/schema";

export const dynamic = "force-dynamic";

// Lista os robos + as ultimas acoes. Protegida pela sessao (middleware).
export async function GET() {
  await ensureRobosTables();
  const robos = await sql`SELECT * FROM robos ORDER BY nome`;
  const acoes = await sql`
    SELECT * FROM robo_acoes ORDER BY
      CASE status WHEN 'proposta' THEN 0 ELSE 1 END, criado_em DESC
    LIMIT 200
  `;
  const execucoes = await sql`SELECT * FROM robo_execucoes ORDER BY iniciado_em DESC LIMIT 15`;
  return NextResponse.json({ robos, acoes, execucoes });
}

// Liga/desliga, troca o modo (simulacao | autonomo) ou ajusta a config de um robo.
// { desligarTodos: true } e o botao de emergencia.
export async function PATCH(request: NextRequest) {
  await ensureRobosTables();
  const body = (await request.json()) as {
    slug?: string;
    ativo?: boolean;
    modo?: string;
    config?: Record<string, unknown>;
    desligarTodos?: boolean;
  };
  if (body.desligarTodos) {
    await sql`UPDATE robos SET ativo = false, atualizado_em = now()`;
    return NextResponse.json({ ok: true });
  }
  if (!body.slug) return NextResponse.json({ error: "slug obrigatório" }, { status: 400 });
  if (body.ativo !== undefined) {
    await sql`UPDATE robos SET ativo = ${body.ativo}, atualizado_em = now() WHERE slug = ${body.slug}`;
  }
  if (body.modo !== undefined) {
    if (body.modo !== "simulacao" && body.modo !== "autonomo") {
      return NextResponse.json({ error: "modo inválido" }, { status: 400 });
    }
    await sql`UPDATE robos SET modo = ${body.modo}, atualizado_em = now() WHERE slug = ${body.slug}`;
  }
  if (body.config) {
    const cfg = JSON.stringify(body.config);
    await sql`UPDATE robos SET config = config || ${cfg}::jsonb, atualizado_em = now() WHERE slug = ${body.slug}`;
  }
  return NextResponse.json({ ok: true });
}
