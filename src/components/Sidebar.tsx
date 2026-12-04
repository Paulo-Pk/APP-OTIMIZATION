import React from 'react';
import {
  LayoutDashboard,
  Zap,
  Gamepad2,
  Cpu,
  Flame,
  Gauge,
  BarChart3,
  Stethoscope,
  Sliders,
  Trash2,
  Wifi,
  Keyboard,
  Layers,
  DownloadCloud,
  History,
  Brain,
  Code2,
  Globe,
  KeyRound,
  Crown,
} from 'lucide-react';
import { TabId, HardwareTelemetry } from '../types';
import { useI18n } from '../i18n';
import { isDesktopApp } from '../services/nativeBridge';
import { useLicense } from '../contexts/LicenseContext';

interface SidebarProps {
  currentTab: TabId;
  onSelectTab: (tab: TabId) => void;
  appliedTweaksCount: number;
  ramTelemetry?: HardwareTelemetry['ram'];
  isAgentConnected?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  onSelectTab,
  appliedTweaksCount,
  ramTelemetry,
  isAgentConnected = false,
}) => {
  const { language, setLanguage, t } = useI18n();
  const { isAdmin, isPro, planLabel, isTabLocked, openActivationModal } = useLicense();
  const desktopMode = isDesktopApp();

  const navGroups: Array<{
    title: string;
    items: { id: TabId; label: string; icon: React.ElementType; count?: number }[];
  }> = [
    {
      title: 'Principal',
      items: [
        { id: 'dashboard', label: t.navigation.dashboard, icon: LayoutDashboard },
        {
          id: 'boost-center',
          label: t.navigation.boostCenter,
          icon: Zap,
          count: appliedTweaksCount > 0 ? appliedTweaksCount : undefined,
        },
        { id: 'ai-assistant', label: t.navigation.aiAssistant, icon: Brain },
      ],
    },
    {
      title: 'Jogos & Desempenho',
      items: [
        { id: 'game-center', label: t.navigation.gameCenter, icon: Gamepad2 },
        { id: 'performance-lab', label: t.navigation.performanceLab, icon: Gauge },
        { id: 'benchmarks', label: t.navigation.benchmarkCenter, icon: BarChart3 },
        { id: 'game-network-accelerator', label: t.navigation.gameNetworkAccelerator, icon: Globe },
      ],
    },
    {
      title: 'Hardware & Rede',
      items: [
        { id: 'hardware-monitor', label: t.navigation.hardwareMonitor, icon: Cpu },
        { id: 'gpu-health', label: t.navigation.gpuHealthLab, icon: Flame },
        { id: 'network-lab', label: t.navigation.networkLab, icon: Wifi },
        { id: 'peripherals', label: t.navigation.peripheralTest, icon: Keyboard },
        { id: 'drivers', label: t.navigation.driverCenter, icon: Layers },
      ],
    },
    {
      title: 'Sistema & Manutenção',
      items: [
        { id: 'diagnostics', label: t.navigation.pcDiagnostics, icon: Stethoscope },
        { id: 'debloat', label: t.navigation.debloatCleaner, icon: Trash2 },
        { id: 'windows-tweaks', label: t.navigation.windowsTweaks, icon: Sliders },
        { id: 'software-hub', label: t.navigation.softwareHub, icon: DownloadCloud },
        { id: 'restore-center', label: t.navigation.restoreCenter, icon: History },
        ...(isAdmin
          ? [{ id: 'admin-licenses' as TabId, label: 'Licenças (Admin)', icon: KeyRound }]
          : []),
        ...(!desktopMode
          ? [{ id: 'dotnet-solution' as TabId, label: t.navigation.dotnetSolution, icon: Code2 }]
          : []),
      ],
    },
  ];

  return (
    <aside className="w-60 bg-[#0a0c13] border-r border-purple-900/20 flex flex-col justify-between shrink-0 select-none overflow-y-auto">
      {/* Grouped Navigation */}
      <div className="p-3 space-y-4">
        {navGroups.map((group) => (
          <div key={group.title} className="space-y-1">
            <div className="px-2.5 py-1 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
              {group.title}
            </div>
            <nav className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = currentTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onSelectTab(item.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors text-left cursor-pointer ${
                      isActive
                        ? 'bg-purple-600/20 text-purple-200 border border-purple-500/40'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-[#131724] border border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 truncate">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-purple-400' : 'text-slate-500'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </div>
                    {isTabLocked(item.id) ? (
                      <span className="text-[9px] font-bold tracking-wider uppercase text-purple-400/90 shrink-0">
                        PRO
                      </span>
                    ) : (
                      item.count !== undefined && (
                        <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-purple-500/25 text-purple-200">
                          {item.count}
                        </span>
                      )
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      {/* Footer System Status & Branding */}
      <div className="p-3 m-2.5 rounded-lg bg-[#0e111a] border border-slate-800/80 text-[11px] space-y-2">
        <div className="flex items-center justify-between text-slate-400">
          <span>{t.navigation.ramUsage}</span>
          <span className="font-mono tabular-nums text-slate-300">
            {isAgentConnected && ramTelemetry && ramTelemetry.totalGB > 0
              ? `${ramTelemetry.percentage.toFixed(0)}% · ${ramTelemetry.usedGB.toFixed(1)}/${ramTelemetry.totalGB.toFixed(0)} GB`
              : '—'}
          </span>
        </div>
        <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
          <div
            className="bg-purple-500 h-full transition-all duration-300"
            style={{
              width:
                isAgentConnected && ramTelemetry && ramTelemetry.totalGB > 0
                  ? `${Math.min(100, Math.max(0, ramTelemetry.percentage))}%`
                  : '0%',
            }}
          />
        </div>

        <div className="flex items-center justify-between text-slate-400 pt-1.5 border-t border-slate-800/60">
          <span className="text-[10px] text-slate-500">Plano</span>
          <button
            type="button"
            onClick={openActivationModal}
            className={`text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
              isPro ? 'text-emerald-400 hover:text-emerald-300' : 'text-purple-400 hover:text-purple-300 underline'
            }`}
          >
            <Crown className="w-3 h-3" />
            <span>{isPro ? planLabel : 'Ativar PRO'}</span>
          </button>
        </div>

        <div className="flex items-center justify-between text-slate-400 pt-1 border-t border-slate-800/60">
          <span className="text-[10px] text-slate-500">Idioma</span>
          <div className="flex items-center gap-1 bg-[#141724] p-0.5 rounded border border-slate-800">
            <button
              onClick={() => setLanguage('pt-BR')}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer transition-colors ${
                language === 'pt-BR'
                  ? 'bg-purple-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              PT
            </button>
            <button
              onClick={() => setLanguage('en-US')}
              className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer transition-colors ${
                language === 'en-US'
                  ? 'bg-purple-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              EN
            </button>
          </div>
        </div>

        <div className="pt-1.5 border-t border-slate-800/70 text-center">
          <div className="text-[9px] uppercase tracking-[0.18em] text-slate-500">
            Desenvolvido por
          </div>
          <div className="mt-0.5 text-[11px] font-black tracking-[0.16em] bg-gradient-to-r from-violet-300 via-purple-300 to-cyan-300 bg-clip-text text-transparent">
            PAULO_PK
          </div>
        </div>
      </div>
    </aside>
  );
};
