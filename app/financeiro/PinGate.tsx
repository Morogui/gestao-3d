"use client";

import { useState } from "react";

export default function PinGate() {
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);

  async function entrar(e: React.FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro("");
    try {
      const res = await fetch("/api/financeiro-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senha }),
      });
      if (res.ok) {
        window.location.reload();
        return;
      }
      setErro("Senha incorreta");
      setSenha("");
    } catch {
      setErro("Erro ao validar. Tente de novo.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <form
        onSubmit={entrar}
        className="w-full max-w-xs rounded-xl border border-gray-300 bg-white p-6 shadow-sm"
      >
        <h1 className="mb-1 text-lg font-semibold text-gray-900">Financeiro</h1>
        <p className="mb-4 text-xs text-gray-500">Digite a senha para acessar.</p>
        <input
          type="password"
          inputMode="numeric"
          autoFocus
          autoComplete="off"
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
          placeholder="Senha"
          className="w-full rounded border border-gray-300 px-3 py-2 text-sm text-gray-900"
        />
        {erro && <p className="mt-2 text-xs text-red-600">{erro}</p>}
        <button
          type="submit"
          disabled={enviando || senha.length === 0}
          className="mt-4 w-full rounded bg-purple-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {enviando ? "Verificando..." : "Entrar"}
        </button>
      </form>
    </div>
  );
}
