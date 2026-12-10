/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

export const dynamic = "force-dynamic";

// Rota TEMPORARIA de diagnostico (somente leitura). Remover depois.
// ?p=/items/MLB123  ou  ?p=/user-products/MLBU123/items  ou  ?q=stam-02 (busca nos anuncios ativos por SKU)
export async function GET(req: NextRequest) {
  const tk = await getValidMLAccessToken();
  if (!tk) return NextResponse.json({ error: "ML desconectado" }, { status: 400 });
  const h = { Authorization: `Bearer ${tk.accessToken}` };

  const q = req.nextUrl.searchParams.get("q");
  if (q) {
    const r = await fetch(
      `https://api.mercadolibre.com/users/${tk.userId}/items/search?seller_sku=${encodeURIComponent(q)}`,
      { headers: h, cache: "no-store" }
    );
    return NextResponse.json({ status: r.status, body: await r.json().catch(() => null) });
  }

  const p = req.nextUrl.searchParams.get("p") || "";
  if (!/^\/(items|user-products)\/[A-Za-z0-9_\/\-]*$/.test(p)) {
    return NextResponse.json({ error: "path invalido" }, { status: 400 });
  }
  const r = await fetch(`https://api.mercadolibre.com${p}`, { headers: h, cache: "no-store" });
  const j: any = await r.json().catch(() => null);
  return NextResponse.json({ status: r.status, body: j });
}
