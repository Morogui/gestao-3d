"use client";

import { useEffect, useState } from "react";

// Aviso global (2026-12-22, pedido do Guilherme): o robo UpSeller -> 7x7 nao pode
// parar em silencio. Se passar mais de 3 h sem leitura nova entre 06h e 23h
// (horario de Brasilia), mostra uma faixa vermelha no topo de todas as abas.
// So le /api/upseller/status. Nao altera nada.
const LIMITE_HORAS = 3;

type Status = {
  ultimaLeitura?: string | null;
  leituras?: { iniciado_em?: string; erro?: string | null }[];
};

function horaBrasilia(): number {
  const h = new Date().toLocaleString("en-US", {
    timeZone: "America/Sao_Paulo",
    hour: "numeric",
    hour12: false,
  });
  return Number(h) % 24;
}

export default function UpsellerAlerta() {
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    async function checar() {
      try {
        const r = await fetch("/api/upseller/status", { cache: "no-store" });
        if (!r.ok) return;
        const j: Status = await r.json();
        const h = horaBrasilia();
        if (h < 6 || h >= 23) {
          if (vivo) setMsg(null);
          return;
        }
        const ult = j.ultimaLeitura ? new Date(j.ultimaLeitura).getTime() : 0;
        const horas = ult ? (Date.now() - ult) / 3600000 : Infinity;
        const erro = j.leituras?.[0]?.erro || null;
        let texto: string | null = null;
        if (horas > LIMITE_HORAS) {
          texto = ult
            ? `Robo UpSeller parado ha ${Math.floor(horas)} h (ultima leitura boa: ${new Date(ult).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}). Pedidos novos NAO estao entrando. Confira se a aba do UpSeller esta aberta e logada e se o plano esta ativo.`
            : "Robo UpSeller sem nenhuma leitura registrada.";
        } else if (erro) {
          texto = `A ultima leitura do robo UpSeller terminou com erro: ${erro}`;
        }
        if (vivo) setMsg(texto);
      } catch {
        /* sem rede: nao mostra nada */
      }
    }
    checar();
    const t = setInterval(checar, 5 * 60 * 1000);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, []);

  if (!msg) return null;
  return (
    <div className="border-b border-red-700 bg-red-900/90 px-4 py-2 text-center text-sm font-semibold text-white">
      {msg}
    </div>
  );
}
