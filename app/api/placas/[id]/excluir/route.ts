import { NextRequest, NextResponse } from "next/server";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

// Exclusão definitiva de placa DESCONTINUADA. Só aceita os ids da lista
// abaixo (autorizados pelo Guilherme em 2026-12-18). Sem {confirmar:true}
// no corpo, apenas simula e devolve quantas linhas seriam apagadas.
const IDS_AUTORIZADOS = [16, 108];

async function tabelasDependentes(): Promise<{ tabela: string; coluna: string }[]> {
  const rows = (await sql(
    `SELECT DISTINCT c.table_name AS tabela, c.column_name AS coluna
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
        AND c.column_name IN ('placa_id','placa')
        AND c.data_type IN ('integer','bigint','smallint')
        AND c.table_name <> 'placas'`
  )) as { tabela: string; coluna: string }[];
  const fks = (await sql(
    `SELECT DISTINCT cl.relname AS tabela, a.attname AS coluna
       FROM pg_constraint k
       JOIN pg_class cl ON cl.oid = k.conrelid
       JOIN pg_class rf ON rf.oid = k.confrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.contype = 'f' AND rf.relname = 'placas'`
  )) as { tabela: string; coluna: string }[];
  const mapa = new Map<string, { tabela: string; coluna: string }>();
  for (const r of [...rows, ...fks]) mapa.set(r.tabela + "." + r.coluna, r);
  return [...mapa.values()].filter(
    (r) => /^[a-z_][a-z0-9_]*$/i.test(r.tabela) && /^[a-z_][a-z0-9_]*$/i.test(r.coluna)
  );
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const id = Number(params.id);
  if (!IDS_AUTORIZADOS.includes(id)) {
    return NextResponse.json({ error: "id não autorizado para exclusão" }, { status: 403 });
  }
  let confirmar = false;
  try {
    const b = await req.json();
    confirmar = b?.confirmar === true;
  } catch {}

  const p = (await sql(`SELECT id, nome, descontinuada FROM placas WHERE id = $1`, [id])) as any[];
  if (!p.length) return NextResponse.json({ error: "placa não existe" }, { status: 404 });
  if (!p[0].descontinuada) {
    return NextResponse.json({ error: "placa não está descontinuada" }, { status: 409 });
  }

  const deps = await tabelasDependentes();
  const contagem: Record<string, number> = {};
  for (const d of deps) {
    const r = (await sql(
      `SELECT COUNT(*)::int AS n FROM "${d.tabela}" WHERE "${d.coluna}" = $1`,
      [id]
    )) as any[];
    contagem[d.tabela + "." + d.coluna] = r[0].n;
  }

  if (!confirmar) {
    return NextResponse.json({ simulacao: true, placa: p[0], seriaApagado: contagem });
  }

  const apagado: Record<string, number> = {};
  for (const d of deps) {
    if (!contagem[d.tabela + "." + d.coluna]) continue;
    await sql(`DELETE FROM "${d.tabela}" WHERE "${d.coluna}" = $1`, [id]);
    apagado[d.tabela + "." + d.coluna] = contagem[d.tabela + "." + d.coluna];
  }
  await sql(`DELETE FROM placas WHERE id = $1`, [id]);
  return NextResponse.json({ ok: true, placa: p[0], apagado });
}
