import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureUpsellerTables } from "@/lib/upseller/schema";
import { calcularDivergencias, gerarToken, getConfig, setConfig } from "@/lib/upseller/ingest";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  await ensureUpsellerTables();
  const leituras = (await sql`
    SELECT id, iniciado_em, concluido_em, origem, pedidos, novos, atualizados, abas, erro
    FROM upseller_leituras ORDER BY id DESC LIMIT 8
  `) as Record<string, unknown>[];
  const tot = (await sql`
    SELECT count(*)::int AS n, max(ultima_leitura) AS ultima FROM upseller_pedidos
  `) as { n: number; ultima: string | null }[];
  const modo = (await getConfig("modo")) ?? "paralelo";
  const temToken = Boolean(await getConfig("token_hash"));
  let divergencias = null;
  try {
    divergencias = await calcularDivergencias();
  } catch (e) {
    divergencias = { erro: e instanceof Error ? e.message : "erro" };
  }
  return NextResponse.json({
    modo,
    temToken,
    totalPedidos: tot[0]?.n ?? 0,
    ultimaLeitura: tot[0]?.ultima ?? null,
    leituras,
    divergencias,
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { acao?: string; modo?: string };
  if (body.acao === "gerar-token") {
    const token = await gerarToken();
    return NextResponse.json({ ok: true, token });
  }
  if (body.acao === "modo" && (body.modo === "paralelo" || body.modo === "ativo")) {
    await setConfig("modo", body.modo);
    return NextResponse.json({ ok: true, modo: body.modo });
  }
  return NextResponse.json({ error: "acao invalida" }, { status: 400 });
}
