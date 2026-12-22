import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

type Linha = {
  plataforma: string;
  pedido_id: string;
  data_criado: string;
  total_amount: number | string | null;
  conta: string | null;
  itens: unknown;
};

// Busca o pedido na base do 7x7 pelo numero, para preencher o formulario.
export async function GET(req: NextRequest) {
  const numero = (req.nextUrl.searchParams.get("numero") || "").trim();
  if (numero.length < 5) return NextResponse.json({ achou: false });
  const rows = (await sql`
    SELECT plataforma, pedido_id, data_criado, total_amount, conta, itens
    FROM pedidos_cache WHERE pedido_id = ${numero} LIMIT 1
  `) as Linha[];
  const p = rows[0];
  if (!p) return NextResponse.json({ achou: false });
  const brutos = Array.isArray(p.itens) ? (p.itens as Record<string, unknown>[]) : [];
  const itens = brutos.map((i) => ({
    titulo: String(i.title ?? i.titulo ?? i.name ?? i.nome ?? ""),
    sku: String(i.sku ?? i.seller_sku ?? i.sellerSku ?? ""),
    qtd: Number(i.quantity ?? i.qtd ?? 1) || 1,
  }));
  return NextResponse.json({
    achou: true,
    plataforma: p.plataforma,
    conta: p.conta,
    data: p.data_criado,
    total: Number(p.total_amount) || 0,
    itens,
  });
}
