/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getValidMLAccessToken } from "@/lib/ml-auth";

export const dynamic = "force-dynamic";

// Rota TEMPORARIA de diagnostico: devolve variacoes de um anuncio ML. Remover depois.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") || "";
  if (!/^MLB\d+$/.test(id)) return NextResponse.json({ error: "id invalido" }, { status: 400 });
  const tk = await getValidMLAccessToken();
  if (!tk) return NextResponse.json({ error: "ML desconectado" }, { status: 400 });
  const r = await fetch(`https://api.mercadolibre.com/items/${id}`, {
    headers: { Authorization: `Bearer ${tk.accessToken}` },
    cache: "no-store",
  });
  const j: any = await r.json().catch(() => null);
  if (!j) return NextResponse.json({ status: r.status }, { status: 502 });
  return NextResponse.json({
    status: r.status,
    id: j.id,
    price: j.price,
    seller_custom_field: j.seller_custom_field,
    variations: (j.variations ?? []).map((v: any) => ({
      id: v.id,
      price: v.price,
      seller_custom_field: v.seller_custom_field,
      attributes: v.attributes,
      attribute_combinations: (v.attribute_combinations ?? []).map((a: any) => a.value_name),
      user_product_id: v.user_product_id,
    })),
  });
}
