import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";
import {
  ACOES,
  PLATAFORMAS,
  RECLAMACOES,
  garantirTabelaDevolucoes,
  limparPlacas,
  num,
  sincronizarEstoqueDevolucao,
  texto,
} from "@/lib/devolucoes";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!id) return NextResponse.json({ error: "id invalido" }, { status: 400 });
  const b = await req.json();
  const plataforma = String(b.plataforma || "");
  const acao = String(b.acao || "aguardando");
  const reclamacao = String(b.reclamacao || "nenhuma");
  if (!PLATAFORMAS.includes(plataforma)) return NextResponse.json({ error: "plataforma invalida" }, { status: 400 });
  if (!ACOES.includes(acao)) return NextResponse.json({ error: "acao invalida" }, { status: 400 });
  if (!RECLAMACOES.includes(reclamacao)) return NextResponse.json({ error: "reclamacao invalida" }, { status: 400 });
  await garantirTabelaDevolucoes();
  const placas = limparPlacas(b.placas_estoque);
  const placaId = placas[0]?.placaId ?? null;
  const pecasTotal = placas.reduce((a, x) => a + x.pecas, 0);
  await sql`
    UPDATE devolucoes SET
      data_recebimento = ${texto(b.data_recebimento) ?? new Date().toISOString().slice(0, 10)}::date,
      plataforma = ${plataforma}, conta = ${texto(b.conta)}, pedido_id = ${texto(b.pedido_id)},
      sku = ${texto(b.sku)}, produto = ${texto(b.produto)},
      qtd = ${Math.max(1, Math.round(Number(b.qtd) || 1))},
      motivo = ${texto(b.motivo)}, estado = ${texto(b.estado)}, acao = ${acao},
      placa_id = ${placaId}, pecas_estoque = ${pecasTotal}, placas_estoque = ${JSON.stringify(placas)}::jsonb,
      reclamacao = ${reclamacao}, reclamacao_numero = ${texto(b.reclamacao_numero)},
      reembolso = ${num(b.reembolso)}, frete_devolucao = ${num(b.frete_devolucao)},
      produto_perdido = ${num(b.produto_perdido)}, ressarcimento = ${num(b.ressarcimento)},
      valor_pedido = ${num(b.valor_pedido)}, observacao = ${texto(b.observacao)}
    WHERE id = ${id}
  `;
  await sincronizarEstoqueDevolucao(id);
  return NextResponse.json({ ok: true, id });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!id) return NextResponse.json({ error: "id invalido" }, { status: 400 });
  await garantirTabelaDevolucoes();
  // desfaz o estoque que esta devolucao somou, antes de apagar
  await sql`UPDATE devolucoes SET acao = 'aguardando' WHERE id = ${id}`;
  await sincronizarEstoqueDevolucao(id);
  await sql`DELETE FROM devolucoes WHERE id = ${id}`;
  return NextResponse.json({ ok: true });
}
