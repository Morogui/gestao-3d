import { NextResponse } from "next/server";
import { getConfig, setConfig } from "@/lib/upseller/ingest";

export const dynamic = "force-dynamic";

// GET  /api/upseller/modo            -> { modo }
// POST /api/upseller/modo {modo}     -> troca entre "paralelo" e "ativo".
// "ativo": os pedidos do UpSeller viram a fonte da demanda/producao e da
// baixa de estoque (ver lib/upseller/pedidos.ts). Exige login do sistema.
export async function GET() {
  const modo = (await getConfig("modo")) ?? "paralelo";
  return NextResponse.json({ modo });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { modo?: string };
  if (body.modo !== "ativo" && body.modo !== "paralelo") {
    return NextResponse.json({ erro: "modo deve ser 'ativo' ou 'paralelo'" }, { status: 400 });
  }
  await setConfig("modo", body.modo);
  return NextResponse.json({ modo: body.modo });
}
