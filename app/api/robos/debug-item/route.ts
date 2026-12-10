/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

export const dynamic = "force-dynamic";

// Rota TEMPORARIA de diagnostico (somente leitura). Remover depois.
// ?p=/items/MLB123           -> GET direto
// ?s=status=active&limit=5   -> /users/{id}/items/search?<s>
// ?q=SKU                     -> /users/{id}/items/search?seller_sku=SKU
export async function GET(req: NextRequest) {
  const tk = await getValidMLAccessToken();
  if (!tk) return NextResponse.json({ error: "ML desconectado" }, { status: 400 });
  const h = { Authorization: `Bearer ${tk.accessToken}` };
  const base = "https://api.mercadolibre.com";

  const q = req.nextUrl.searchParams.get("q");
  const s = req.nextUrl.searchParams.get("s");
  let url = "";
  if (q) url = `${base}/users/${tk.userId}/items/search?seller_sku=${encodeURIComponent(q)}`;
  else if (s && /^[A-Za-z0-9_=&%.\-+]*$/.test(s)) url = `${base}/users/${tk.userId}/items/search?${s}`;
  else {
    const p = req.nextUrl.searchParams.get("p") || "";
    if (!/^\/(items|user-products)\/[A-Za-z0-9_\/\-]*$/.test(p)) {
      return NextResponse.json({ error: "path invalido" }, { status: 400 });
    }
    url = `${base}${p}`;
  }
  const r = await fetch(url, { headers: h, cache: "no-store" });
  const j: any = await r.json().catch(() => null);
  return NextResponse.json({ status: r.status, body: j });
}
