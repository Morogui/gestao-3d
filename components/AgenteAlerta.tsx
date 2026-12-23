"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

// Aviso na aba Robôs: o botão "Rodar agora" só cria um pedido; quem executa é o
// agente 12 (Maestri), que avisa que está vivo a cada 60 s (GET ?hb=1).
// Se ficar mais de 3 min sem sinal, mostra faixa vermelha. (2026-12-23)
type Estado = {
  ultimo_contato: string | null;
  aberto: { id: number; status: string; criado_em: string } | null;
};

export default function AgenteAlerta() {
  const pathname = usePathname() ?? "";
  const [e, setE] = useState<Estado | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const ativo = pathname === "/robos" || pathname.startsWith("/robos/");

  useEffect(() => {
    if (!ativo) return;
    let vivo = true;
    async function ler() {
      try {
        const r = await fetch("/api/robos/agente-12", { cache: "no-store" });
        if (r.ok && vivo) {
          setE(await r.json());
          setAgora(Date.now());
        }
      } catch {}
    }
    ler();
    const t = setInterval(ler, 30000);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [ativo]);

  if (!ativo || !e) return null;
  const uc = e.ultimo_contato ? new Date(e.ultimo_contato).getTime() : 0;
  const min = uc ? Math.floor((agora - uc) / 60000) : null;
  const online = min !== null && min <= 3;
  const pendMin =
    e.aberto && e.aberto.status === "pendente"
      ? Math.floor((agora - new Date(e.aberto.criado_em).getTime()) / 60000)
      : 0;

  if (online && pendMin < 10) {
    return (
      <div className="border-b border-green-900/40 bg-green-950/40 px-4 py-1 text-center text-xs text-green-300">
        Agente 12 online: o botão &quot;Rodar agora&quot; será executado.
      </div>
    );
  }
  return (
    <div className="border-b border-red-900 bg-red-950 px-4 py-2 text-center text-sm font-medium text-red-200">
      {online
        ? `Pedido #${e.aberto?.id} pendente há ${pendMin} min mesmo com o agente 12 online. Verifique o terminal 12.`
        : min === null
        ? "Agente 12 OFFLINE: nunca respondeu. O botão só cria o pedido. Abra o terminal 12 no Maestri e peça para ligar o laço de 60 s."
        : `Agente 12 OFFLINE há ${min} min. O botão só cria o pedido; ele não vai rodar até o terminal 12 do Maestri religar o laço de 60 s.`}
    </div>
  );
}
