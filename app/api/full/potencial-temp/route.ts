import { NextResponse } from "next/server";
import { getOrdersRangeML } from "@/lib/pedidos-cache";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// TEMPORÁRIA: vendas ML por anúncio nos últimos N dias, separadas por tipo de envio.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const dias = Math.min(90, Math.max(1, Number(url.searchParams.get("dias") || 30)));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const hoje = new Date();
  const ini = new Date(hoje.getTime() - dias * 86400000);
  const r: any = await getOrdersRangeML(fmt(ini), fmt(hoje));
  if (!r.connected || r.error) return NextResponse.json({ ok: false, connected: r.connected, error: r.error });
  const mapa = new Map<string, any>();
  const modos: Record<string, number> = {};
  for (const o of r.orders as any[]) {
    if (/cancel/i.test(String(o.status || ""))) continue;
    const modo = String(o.shippingMode || "?");
    modos[modo] = (modos[modo] || 0) + 1;
    for (const it of o.items || []) {
      const k = String(it.itemId || it.title);
      const e = mapa.get(k) || { itemId: it.itemId, titulo: it.title, sku: it.sellerSku || it.sku || "", un: 0, porModo: {} as Record<string, number>, ultima: "" };
      const q = Number(it.quantity || 1);
      e.un += q;
      e.porModo[modo] = (e.porModo[modo] || 0) + q;
      if (!e.ultima || o.dateCreated > e.ultima) e.ultima = o.dateCreated;
      mapa.set(k, e);
    }
  }
  const itens = [...mapa.values()].sort((a, b) => b.un - a.un);
  return NextResponse.json({ ok: true, dias, modos, itens });
}
