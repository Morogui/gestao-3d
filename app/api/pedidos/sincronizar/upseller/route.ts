import { NextRequest, NextResponse } from "next/server";
import {
  tokenValido,
  iniciarLeitura,
  gravarLote,
  concluirLeitura,
  UpPedido,
} from "@/lib/upseller/ingest";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Rota PUBLICA pelo prefixo /api/pedidos/sincronizar (middleware): se
// autentica sozinha pelo token no corpo. O robo roda numa aba do
// app.upseller.com e envia com Content-Type text/plain (evita preflight).
const CORS = {
  "Access-Control-Allow-Origin": "https://app.upseller.com",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(req: NextRequest) {
  let body: {
    token?: string;
    fase?: "inicio" | "lote" | "fim";
    origem?: string;
    leituraId?: number;
    pedidos?: UpPedido[];
    abas?: unknown;
    erro?: string | null;
  };
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ error: "json invalido" }, { status: 400, headers: CORS });
  }

  if (!(await tokenValido(body.token))) {
    return NextResponse.json({ error: "token invalido" }, { status: 401, headers: CORS });
  }

  try {
    if (body.fase === "inicio") {
      const id = await iniciarLeitura(body.origem ?? "robo");
      return NextResponse.json({ ok: true, leituraId: id }, { headers: CORS });
    }
    if (body.fase === "lote") {
      if (!body.leituraId || !Array.isArray(body.pedidos)) {
        return NextResponse.json({ error: "faltam dados" }, { status: 400, headers: CORS });
      }
      const r = await gravarLote(body.leituraId, body.pedidos.slice(0, 500));
      return NextResponse.json({ ok: true, ...r }, { headers: CORS });
    }
    if (body.fase === "fim") {
      if (!body.leituraId) {
        return NextResponse.json({ error: "faltam dados" }, { status: 400, headers: CORS });
      }
      await concluirLeitura(body.leituraId, body.abas, body.erro ?? null);
      return NextResponse.json({ ok: true }, { headers: CORS });
    }
    return NextResponse.json({ error: "fase invalida" }, { status: 400, headers: CORS });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "erro" },
      { status: 500, headers: CORS }
    );
  }
}
