import React from 'react';
import { Lock, Crown, KeyRound, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { useLicense } from '../../contexts/LicenseContext';

interface ProFeatureGateProps {
  featureName: string;
  featureDescription: string;
  onBackToDashboard: () => void;
}

const PRO_BENEFITS = [
  'Assistente IA com respostas diretas e contexto real do seu PC',
  'Central de Otimização (Boost) e Tweaks avançados do Windows com reversão',
  'Laboratórios de Desempenho (PresentMon), GPU Health, Rede e Benchmarks',
  'Acelerador de Rede para Jogos e Software Hub com backup pós-formatação',
];

export const ProFeatureGate: React.FC<ProFeatureGateProps> = ({
  featureName,
  featureDescription,
  onBackToDashboard,
}) => {
  const { openActivationModal } = useLicense();

  return (
    <div className="max-w-2xl mx-auto py-8 animate-fade-in">
      <div className="rounded-xl bg-[#0f121b] border border-purple-500/35 p-6 sm:p-8 space-y-6">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center text-purple-300 shrink-0">
            <Lock className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
              <Crown className="w-3.5 h-3.5" />
              <span>Recurso Exclusivo · PC Control Ultimate PRO</span>
            </div>
            <h1 className="text-xl font-black text-white">{featureName}</h1>
            <p className="text-xs text-slate-400 leading-relaxed">{featureDescription}</p>
          </div>
        </div>

        <div className="border-t border-slate-800 pt-5 space-y-2.5">
          <div className="text-xs font-bold text-slate-300 uppercase tracking-wider">
            O que você desbloqueia com um código PRO
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {PRO_BENEFITS.map((benefit) => (
              <div
                key={benefit}
                className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>{benefit}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="border-t border-slate-800 pt-5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToDashboard}
            className="px-4 py-2 rounded-lg bg-[#161a27] hover:bg-[#1e2436] border border-slate-700 text-slate-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Voltar ao Painel Gratuito</span>
          </button>

          <button
            type="button"
            onClick={openActivationModal}
            className="px-5 py-2.5 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center gap-2 cursor-pointer shadow-lg shadow-purple-600/25 border border-purple-400/40"
          >
            <KeyRound className="w-4 h-4" />
            <span>Ativar Código PRO</span>
          </button>
        </div>
      </div>
    </div>
  );
};
