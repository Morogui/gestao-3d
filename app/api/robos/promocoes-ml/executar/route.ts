import { NextResponse } from "next/server";
import { executarRoboPromocoesML } from "@/lib/robos/promocoes-ml";
import { abrirPedidoAgente12 } from "@/lib/robos/agente-12";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Rodar agora (botao da aba Robos). Protegida pela sessao (middleware).
// Ao rodar, tambem abre um pedido para o agente 12 (Precificador) comecar o processo manual no painel do ML.
export async function POST() {
  const r = await executarRoboPromocoesML("manual");
  if (!r.ok) return NextResponse.json({ error: r.motivo }, { status: 400 });
  let pedido: { id: number; novo: boolean } | null = null;
  try {
    pedido = await abrirPedidoAgente12("manual");
  } catch {
    // o pedido ao agente nunca derruba a rodada do robô
  }
  return NextResponse.json({ ...r.resumo, pedidoAgente: pedido });
}
