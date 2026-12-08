import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Lançamentos destinados ao Gui (botão G da aba Financeiro).
// GET  ?mes=YYYY-MM (omitido = todos os meses)
// POST { id, destino: 'empresa'|'gui'|'dividido', valorGui?, motivoGui? } — marca/ajusta manualmente

async function garantirColunasGui() {
  await sql`ALTER TABLE financeiro_lancamentos ADD COLUMN IF NOT EXISTS destino text NOT NULL DEFAULT 'empresa'`;
  await sql`ALTER TABLE financeiro_lancamentos ADD COLUMN IF NOT EXISTS valor_gui numeric`;
  await sql`ALTER TABLE financeiro_lancamentos ADD COLUMN IF NOT EXISTS motivo_gui text`;
}

type Row = {
  id: number;
  tipo: string;
  categoria: string | null;
  descricao: string | null;
  fornecedor: string | null;
  valor: string | number;
  destino: string;
  valor_gui: string | number | null;
  motivo_gui: string | null;
  data: string | null;
};

export async function GET(req: NextRequest) {
  await garantirColunasGui();
  const mes = req.nextUrl.searchParams.get("mes");
  const rows = (await sql`
    SELECT id, tipo, categoria, descricao, fornecedor, valor, destino, valor_gui, motivo_gui,
           to_char(COALESCE(data_pagamento, data_vencimento), 'YYYY-MM-DD') AS data
    FROM financeiro_lancamentos
    WHERE destino <> 'empresa'
      AND (${mes}::text IS NULL OR to_char(COALESCE(data_pagamento, data_vencimento), 'YYYY-MM') = ${mes})
    ORDER BY COALESCE(data_pagamento, data_vencimento) DESC, id DESC
  `) as Row[];

  const itens = rows.map((r) => ({
    id: r.id,
    data: r.data,
    tipo: r.tipo,
    categoria: r.categoria,
    descricao: r.descricao,
    fornecedor: r.fornecedor,
    valorTotal: Number(r.valor),
    valorGui: r.valor_gui == null ? Number(r.valor) : Number(r.valor_gui),
    motivo: r.motivo_gui,
    destino: r.destino,
  }));
  const total = itens.reduce((s, i) => s + i.valorGui, 0);
  return NextResponse.json({ mes, total, itens });
}

export async function POST(req: NextRequest) {
  await garantirColunasGui();
  const b = (await req.json().catch(() => ({}))) as {
    id?: number;
    destino?: string;
    valorGui?: number | null;
    motivoGui?: string | null;
  };
  if (!b.id || !["empresa", "gui", "dividido"].includes(b.destino ?? "")) {
    return NextResponse.json({ error: "id e destino válidos são obrigatórios" }, { status: 400 });
  }
  const valorGui = b.destino === "empresa" ? null : b.valorGui ?? null;
  const motivo = b.destino === "empresa" ? null : b.motivoGui ?? null;
  const rows = (await sql`
    UPDATE financeiro_lancamentos
    SET destino = ${b.destino}, valor_gui = ${valorGui}, motivo_gui = ${motivo}
    WHERE id = ${b.id}
    RETURNING id
  `) as { id: number }[];
  if (rows.length === 0) return NextResponse.json({ error: "Lançamento não encontrado" }, { status: 404 });
  return NextResponse.json({ ok: true, id: rows[0].id });
}
