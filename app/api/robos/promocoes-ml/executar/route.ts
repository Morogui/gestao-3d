import { NextResponse } from "next/server";
import { executarRoboPromocoesML } from "@/lib/robos/promocoes-ml";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Rodar agora (botao da aba Robos). Protegida pela sessao (middleware).
export async function POST() {
  const r = await executarRoboPromocoesML("manual");
  if (!r.ok) return NextResponse.json({ error: r.motivo }, { status: 400 });
  return NextResponse.json(r.resumo);
}
