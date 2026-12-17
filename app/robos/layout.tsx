import PromocoesAtivas from "@/components/robos/PromocoesAtivas";

// Aba Robôs: a página em si fica como está; abaixo dela entra o retrato das promoções ativas
// no Mercado Livre devolvido pelo agente 12 a cada "Rodar agora".
export default function RobosLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-6">
      {children}
      <PromocoesAtivas />
    </div>
  );
}
