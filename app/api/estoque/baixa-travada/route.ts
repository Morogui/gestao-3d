import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// TRAVA DA BAIXA AUTOMATICA DE ESTOQUE (2026-12-17, decisao do Guilherme).
// A baixa de estoque NAO acontece mais pelos pedidos do UpSeller/ML/Shopee (nem com etiqueta impressa):
// so quando o produto for dado como baixa/enviado no nosso sistema.
// next.config.mjs reescreve POST /api/estoque/sincronizar-vendas (sem ?simular) para ca.
// Para destravar: remover a regra "rewrites" do next.config.mjs.
async function travado() {
  return NextResponse.json({
    ok: true,
    travado: true,
    motivo: "Baixa automatica travada: o estoque so e descontado quando o produto e dado como baixa no sistema.",
    fonte: "paralelo",
    pedidosDoUpseller: 0,
    pecasBaixadas: 0,
    pecasDevolvidas: 0,
    porPlaca: [],
  });
}

export async function POST() {
  return travado();
}

export async function GET() {
  return travado();
}
