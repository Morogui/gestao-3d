import { cookies } from "next/headers";
import { createHmac, timingSafeEqual } from "crypto";
import PinGate from "./PinGate";
import GuiPanel from "./GuiPanel";

export const dynamic = "force-dynamic";

function cookieValido(token: string | undefined): boolean {
  if (!token) return false;
  const [expStr, sig] = token.split(".");
  if (!expStr || !sig) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) return false;
  const esperado = createHmac("sha256", secret).update("fin:" + expStr).digest("hex");
  const a = Buffer.from(esperado);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Senha extra para a aba Financeiro (pedido do Guilherme em 2026-12-08)
// + botão G com os lançamentos destinados ao Gui.
export default function FinanceiroLayout({ children }: { children: React.ReactNode }) {
  const ok = cookieValido(cookies().get("fin_ok")?.value);
  if (!ok) return <PinGate />;
  return (
    <>
      <GuiPanel />
      {children}
    </>
  );
}
