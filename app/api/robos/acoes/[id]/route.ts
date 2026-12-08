import { NextRequest, NextResponse } from "next/server";
import { desfazerAcao, executarAcao, recusarAcao } from "@/lib/robos/promocoes-ml";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Aprovar (executa), recusar ou desfazer uma acao do robo. Protegida pela sessao.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "id inválido" }, { status: 400 });
  const { acao } = (await request.json()) as { acao?: string };

  if (acao === "aprovar") {
    const r = await executarAcao(id);
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  }
  if (acao === "recusar") {
    await recusarAcao(id);
    return NextResponse.json({ ok: true });
  }
  if (acao === "desfazer") {
    const r = await desfazerAcao(id);
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  }
  return NextResponse.json({ error: "acao inválida" }, { status: 400 });
}
