import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Layers,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  Download,
  CheckCircle2,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';
import { DriverInfo } from '../../types';

interface OfficialUpdateEntry {
  title: string;
  driverClass: string;
  driverModel: string;
  driverManufacturer: string;
  driverVersion: string;
  driverReleaseDate: string;
  isMandatory: boolean;
  supportUrl: string;
}

const CORE_CATEGORIES = new Set(['GPU', 'Rede', 'Audio', 'Chipset', 'Armazenamento']);

function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((tok) => tok.length >= 3 && !['microsoft', 'windows', 'driver', 'device', 'controller', 'adapter'].includes(tok));
}

function findMatchingUpdate(driver: DriverInfo, updates: OfficialUpdateEntry[]): OfficialUpdateEntry | undefined {
  if (updates.length === 0) return undefined;
  const driverTokens = new Set(normalizeTokens(`${driver.device} ${driver.vendor}`));
  if (driverTokens.size === 0) return undefined;

  let best: OfficialUpdateEntry | undefined;
  let bestScore = 0;

  for (const upd of updates) {
    const updTokens = normalizeTokens(`${upd.driverModel} ${upd.title} ${upd.driverManufacturer}`);
    let overlap = 0;
    for (const tok of updTokens) {
      if (driverTokens.has(tok)) overlap++;
    }
    if (overlap >= 2 && overlap > bestScore) {
      bestScore = overlap;
      best = upd;
    }
  }
  return best;
}

export const DriverCenterView: React.FC = () => {
  const { t } = useI18n();
  const [drivers, setDrivers] = useState<DriverInfo[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [filterScope, setFilterScope] = useState<'core' | 'all'>('core');
  const [searchQuery, setSearchQuery] = useState('');

  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [officialUpdates, setOfficialUpdates] = useState<OfficialUpdateEntry[]>([]);
  const [updateCheckInfo, setUpdateCheckInfo] = useState<{
    checked: boolean;
    source?: string;
    checkedAt?: string;
    error?: string | null;
  }>({ checked: false });

  const scanDrivers = useCallback(async () => {
    setIsScanning(true);
    setScanError(null);
    try {
      const result = await nativeBridge.queryInstalledDrivers();
      if (result) {
        setDrivers(result.drivers);
        if (result.scanError) setScanError(result.scanError);
        else if (result.drivers.length === 0) {
          setScanError('O Windows não retornou drivers nesta consulta. Verifique se o serviço WMI está ativo e tente novamente.');
        }
      } else {
        setScanError('Conecte o agente Windows para consultar os drivers instalados.');
      }
    } catch {
      setScanError('Não foi possível consultar os drivers nesta sessão.');
    } finally {
      setIsScanning(false);
    }
  }, []);

  const checkOfficialUpdates = useCallback(async () => {
    setIsCheckingUpdates(true);
    try {
      const res = await nativeBridge.checkOfficialDriverUpdates();
      if (!res) {
        setUpdateCheckInfo({
          checked: true,
          error: 'Conecte o agente Windows para verificar atualizações oficiais WHQL.',
        });
        return;
      }
      setOfficialUpdates(res.updates);
      setUpdateCheckInfo({
        checked: true,
        source: res.source,
        checkedAt: new Date(res.checkedAtUtc).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        error: res.errorMessage,
      });
    } catch {
      setUpdateCheckInfo({
        checked: true,
        error: 'Não foi possível consultar atualizações oficiais no momento.',
      });
    } finally {
      setIsCheckingUpdates(false);
    }
  }, []);

  useEffect(() => {
    void scanDrivers();
  }, [scanDrivers]);

  const enrichedDrivers = useMemo(() => {
    return drivers.map((driver) => {
      const matched = findMatchingUpdate(driver, officialUpdates);
      if (!matched) return driver;
      return {
        ...driver,
        latestOfficialVersion: matched.driverVersion,
        updateAvailable: true,
        updateSource: updateCheckInfo.source || 'Windows Update (WHQL Oficial)',
        updateTitle: matched.title,
        officialUrl: matched.supportUrl || driver.officialUrl,
      };
    });
  }, [drivers, officialUpdates, updateCheckInfo.source]);

  const visibleDrivers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedDrivers.filter((d) => {
      if (filterScope === 'core' && !CORE_CATEGORIES.has(d.category) && !d.updateAvailable) {
        return false;
      }
      if (!q) return true;
      return (
        d.device.toLowerCase().includes(q) ||
        d.vendor.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.installedVersion.toLowerCase().includes(q)
      );
    });
  }, [enrichedDrivers, filterScope, searchQuery]);

  const coreCount = drivers.filter((d) => CORE_CATEGORIES.has(d.category)).length;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Layers className="w-4 h-4" /> {t.driverCenter.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.driverCenter.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            Compare a versão instalada no Windows com atualizações oficiais WHQL e acesse o portal oficial do fabricante.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void scanDrivers()}
            disabled={isScanning}
            className="flex items-center gap-2 text-xs text-slate-200 bg-[#141829] hover:bg-[#1c2238] px-3 py-2 rounded-lg border border-slate-700 font-semibold disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-purple-400 ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? 'Lendo...' : 'Atualizar Lista'}</span>
          </button>

          <button
            type="button"
            onClick={() => void checkOfficialUpdates()}
            disabled={isCheckingUpdates}
            className="flex items-center gap-2 text-xs text-white bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 px-3.5 py-2 rounded-lg border border-purple-400/40 font-bold disabled:opacity-50 cursor-pointer shadow-md shadow-purple-600/20"
          >
            <Download className={`w-3.5 h-3.5 ${isCheckingUpdates ? 'animate-bounce' : ''}`} />
            <span>{isCheckingUpdates ? 'Consultando Windows Update...' : 'Verificar Versão Oficial'}</span>
          </button>
        </div>
      </div>

      {scanError && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-amber-200">
          {scanError}
        </div>
      )}

      {/* Official Updates Result Card */}
      {updateCheckInfo.checked && (
        <div
          className={`p-4 rounded-xl border text-xs space-y-3 ${
            officialUpdates.length > 0
              ? 'bg-[#121629] border-purple-500/40'
              : updateCheckInfo.error
              ? 'bg-[#1f1812] border-amber-500/40'
              : 'bg-[#0e1918] border-emerald-500/30'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-white">
              {officialUpdates.length > 0 ? (
                <>
                  <Download className="w-4 h-4 text-purple-400" />
                  <span>{officialUpdates.length} atualização(ões) oficial(is) de driver encontrada(s)</span>
                </>
              ) : updateCheckInfo.error ? (
                <span className="text-amber-300">{updateCheckInfo.error}</span>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span className="text-emerald-300">
                    Nenhuma atualização pendente encontrada no catálogo oficial WHQL do Windows Update
                  </span>
                </>
              )}
            </div>
            {updateCheckInfo.checkedAt && (
              <span className="text-[11px] font-mono text-slate-400">
                {updateCheckInfo.source} · {updateCheckInfo.checkedAt}
              </span>
            )}
          </div>

          {officialUpdates.length > 0 && (
            <div className="divide-y divide-slate-800/80">
              {officialUpdates.map((upd, idx) => (
                <div key={idx} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-white">{upd.title || upd.driverModel}</div>
                    <div className="text-[11px] text-slate-400">
                      {upd.driverManufacturer} · Versão oficial:{' '}
                      <span className="text-emerald-400 font-mono font-bold">{upd.driverVersion}</span> ({upd.driverReleaseDate})
                    </div>
                  </div>
                  <a
                    href={upd.supportUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-400/40 text-purple-200 font-semibold shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Portal Oficial</span>
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#0f121b] border border-slate-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilterScope('core')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              filterScope === 'core'
                ? 'bg-purple-600 text-white border border-purple-400/40'
                : 'bg-[#151926] text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            Principais ({coreCount})
          </button>
          <button
            type="button"
            onClick={() => setFilterScope('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              filterScope === 'all'
                ? 'bg-purple-600 text-white border border-purple-400/40'
                : 'bg-[#151926] text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            Todos os dispositivos ({drivers.length})
          </button>
        </div>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Buscar por dispositivo, marca ou versão..."
          className="w-full sm:w-64 bg-[#0a0c13] border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-purple-500"
        />
      </div>

      {/* Drivers List Table */}
      <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
          <span className="font-bold text-white uppercase tracking-wider">
            Drivers Instalados no Windows
          </span>
          <span className="text-slate-400 font-mono">
            {isScanning ? 'Consultando Windows...' : `${visibleDrivers.length} exibido(s)`}
          </span>
        </div>

        <div className="divide-y divide-slate-800/80">
          {visibleDrivers.length === 0 && !isScanning && (
            <div className="py-8 text-center text-xs text-slate-500">
              {drivers.length === 0
                ? 'Nenhum dispositivo ou driver foi retornado pelo Windows nesta consulta.'
                : 'Nenhum driver encontrado com esse filtro.'}
            </div>
          )}
          {visibleDrivers.map((driver, idx) => {
            const hasVerifiedSignature =
              driver.status === 'Verificado via WMI' ||
              /assinado|signed|verificado/i.test(driver.signatureStatus || '');

            return (
              <div
                key={`${driver.deviceInstanceId || driver.device}-${idx}`}
                className="py-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-white text-sm">{driver.device}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                      {driver.category}
                    </span>
                    {hasVerifiedSignature && (
                      <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3" /> Assinado
                      </span>
                    )}
                    {driver.updateAvailable && driver.latestOfficialVersion && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-200 border border-purple-400/40">
                        Nova versão: {driver.latestOfficialVersion}
                      </span>
                    )}
                  </div>
                  <div className="text-slate-400 text-[11px] flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span>{driver.vendor}</span>
                    <span>
                      Instalada:{' '}
                      <span className="text-slate-200 font-mono font-semibold">{driver.installedVersion}</span>{' '}
                      ({driver.releaseDate})
                    </span>
                    {driver.latestOfficialVersion ? (
                      <span className="text-emerald-400 font-semibold">
                        Oficial mais recente: <span className="font-mono">{driver.latestOfficialVersion}</span>
                      </span>
                    ) : updateCheckInfo.checked && !updateCheckInfo.error ? (
                      <span className="text-slate-500">Sem atualização pendente no Windows Update</span>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={driver.officialUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141829] hover:bg-[#1b223d] border border-purple-500/40 text-purple-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-purple-400" />
                    <span>{t.driverCenter.officialPortal}</span>
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
