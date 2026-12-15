import { NextRequest, NextResponse } from "next/server";
import { executarRoboPromocoesML } from "@/lib/robos/promocoes-ml";
import { abrirPedidoAgente12 } from "@/lib/robos/agente-12";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Chamada do cron da Vercel (vercel.json). Fica sob /api/pedidos/sincronizar/
// de proposito: esse prefixo ja e publico no middleware (cron nao tem cookie
// de sessao). A protecao aqui e o CRON_SECRET: a Vercel envia
// "Authorization: Bearer <CRON_SECRET>" automaticamente quando a variavel de
// ambiente CRON_SECRET existe no projeto. Sem ela, a rota recusa tudo.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET não configurado" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const r = await executarRoboPromocoesML("cron");
  if (!r.ok) return NextResponse.json({ ok: false, motivo: r.motivo });
  try {
    // só abre pedido novo se não houver outro aberto (pendente/em andamento)
    await abrirPedidoAgente12("cron");
  } catch {
    // o pedido ao agente nunca derruba o cron
  }
  return NextResponse.json({ ok: true, resumo: r.resumo });
}
