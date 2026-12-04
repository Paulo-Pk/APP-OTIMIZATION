import React, { useState, useEffect, useMemo } from 'react';
import {
  KeyRound,
  Plus,
  Copy,
  Check,
  Ban,
  Trash2,
  ShieldAlert,
  Search,
  Crown,
} from 'lucide-react';
import {
  useLicense,
  LicenseDurationType,
  LicenseKeyRecord,
  LicenseKeyStatus,
  formatLicenseDuration,
} from '../../contexts/LicenseContext';

export const AdminLicensesView: React.FC = () => {
  const {
    isAdmin,
    generateLicenseKeys,
    revokeLicenseKey,
    deleteAvailableLicenseKey,
    subscribeAdminLicenseKeys,
  } = useLicense();

  const [keys, setKeys] = useState<LicenseKeyRecord[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [count, setCount] = useState<number>(1);
  const [durationType, setDurationType] = useState<LicenseDurationType>('lifetime');
  const [note, setNote] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [lastGeneratedCodes, setLastGeneratedCodes] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | LicenseKeyStatus>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');

  useEffect(() => {
    if (!isAdmin) return;
    const unsub = subscribeAdminLicenseKeys(
      (rows) => {
        setKeys(rows);
        setLoadError(null);
      },
      (err) => setLoadError(err)
    );
    return () => unsub();
  }, [isAdmin, subscribeAdminLicenseKeys]);

  const stats = useMemo(() => {
    let available = 0;
    let redeemed = 0;
    let revoked = 0;
    for (const k of keys) {
      if (k.status === 'available') available++;
      else if (k.status === 'redeemed') redeemed++;
      else if (k.status === 'revoked') revoked++;
    }
    return { total: keys.length, available, redeemed, revoked };
  }, [keys]);

  const filteredKeys = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return keys.filter((k) => {
      if (statusFilter !== 'all' && k.status !== statusFilter) return false;
      if (!q) return true;
      return (
        k.code.toLowerCase().includes(q) ||
        k.note.toLowerCase().includes(q) ||
        k.redeemedByEmail.toLowerCase().includes(q)
      );
    });
  }, [keys, statusFilter, searchTerm]);

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto py-10">
        <div className="p-6 rounded-xl bg-[#0f121b] border border-rose-500/40 flex items-start gap-3">
          <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h1 className="text-base font-bold text-white">Acesso Restrito ao Administrador</h1>
            <p className="text-xs text-slate-400">
              Este painel de geração de licenças PRO está disponível apenas para a conta proprietária do aplicativo.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCode(text);
      setTimeout(() => setCopiedCode((curr) => (curr === text ? null : curr)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGenerating) return;
    setIsGenerating(true);
    setActionError(null);
    const res = await generateLicenseKeys({ count, durationType, note });
    setIsGenerating(false);
    if (res.success) {
      setLastGeneratedCodes(res.codes);
      setNote('');
    } else {
      setActionError(res.error || 'Erro ao gerar códigos.');
    }
  };

  const handleRevoke = async (code: string) => {
    setActionError(null);
    const res = await revokeLicenseKey(code);
    if (!res.success) setActionError(res.error || 'Falha ao revogar.');
  };

  const handleDelete = async (code: string) => {
    setActionError(null);
    const res = await deleteAvailableLicenseKey(code);
    if (!res.success) setActionError(res.error || 'Falha ao excluir.');
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#171228] via-[#1a1430] to-[#0f111a] border border-purple-900/40">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Crown className="w-4 h-4" />
            <span>Painel do Proprietário · Comercialização PRO</span>
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">Gerador e Gestão de Códigos PRO</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            Gere códigos únicos no Firestore para vender a versão PRO do PC Control Ultimate, acompanhe ativações em tempo real e revogue chaves quando necessário.
          </p>
        </div>

        <div className="flex items-center gap-5 text-xs font-mono tabular-nums shrink-0">
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Disponíveis</div>
            <div className="text-lg font-black text-emerald-400">{stats.available}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Ativados</div>
            <div className="text-lg font-black text-purple-300">{stats.redeemed}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Revogados</div>
            <div className="text-lg font-black text-slate-400">{stats.revoked}</div>
          </div>
        </div>
      </div>

      {/* Generator Form */}
      <form
        onSubmit={handleGenerate}
        className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4"
      >
        <div className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-purple-400" />
          <span>Gerar Novos Códigos de Ativação</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 font-semibold block">Quantidade (1–25)</label>
            <input
              type="number"
              min={1}
              max={25}
              value={count}
              onChange={(e) => setCount(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
              className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white font-mono tabular-nums outline-none focus:border-purple-500"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-400 font-semibold block">Validade da Licença</label>
            <select
              value={durationType}
              onChange={(e) => setDurationType(e.target.value as LicenseDurationType)}
              className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white outline-none focus:border-purple-500"
            >
              <option value="lifetime">Vitalício (Sem expiração)</option>
              <option value="yearly">Anual (365 dias)</option>
              <option value="monthly">Mensal (30 dias)</option>
              <option value="hourly">Acesso temporário (1 hora)</option>
            </select>
          </div>

          <div className="space-y-1 md:col-span-2">
            <label className="text-slate-400 font-semibold block">
              Observação / Cliente (opcional)
            </label>
            <input
              type="text"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ex.: Venda Pix - Cliente João / Lote Lançamento"
              className="w-full px-3 py-2 rounded-lg bg-[#0a0c13] border border-slate-700 text-white outline-none focus:border-purple-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-slate-500">
            Cada código só pode ser resgatado 1 única vez por uma Conta Google verificada.
          </span>
          <button
            type="submit"
            disabled={isGenerating}
            className="px-4 py-2 rounded-lg bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{isGenerating ? 'Gerando no Firestore...' : 'Gerar Código(s) PRO'}</span>
          </button>
        </div>

        {lastGeneratedCodes.length > 0 && (
          <div className="p-3.5 rounded-lg bg-emerald-950/30 border border-emerald-500/40 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-emerald-300">
                {lastGeneratedCodes.length} código(s) gerado(s) com sucesso:
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(lastGeneratedCodes.join('\n'))}
                className="text-emerald-300 hover:text-white underline font-semibold cursor-pointer"
              >
                {copiedCode === lastGeneratedCodes.join('\n') ? 'Copiado!' : 'Copiar todos'}
              </button>
            </div>
            <div className="flex flex-wrap gap-2 font-mono tabular-nums text-[11px] text-white">
              {lastGeneratedCodes.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => void handleCopy(c)}
                  className="px-2.5 py-1 rounded bg-[#0a0c13] border border-emerald-500/30 hover:border-emerald-400 flex items-center gap-1.5 cursor-pointer"
                >
                  <span>{c}</span>
                  {copiedCode === c ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3 text-slate-400" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {(actionError || loadError) && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
            {actionError || loadError}
          </div>
        )}
      </form>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 rounded-xl bg-[#0f121b] border border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `Todos (${stats.total})` },
              { id: 'available', label: `Disponíveis (${stats.available})` },
              { id: 'redeemed', label: `Ativados (${stats.redeemed})` },
              { id: 'revoked', label: `Revogados (${stats.revoked})` },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                statusFilter === f.id
                  ? 'bg-purple-600 text-white'
                  : 'bg-[#151926] text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar código, e-mail ou nota..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0a0c13] border border-slate-800 text-xs text-white outline-none focus:border-purple-500"
          />
        </div>
      </div>

      {/* Keys Table */}
      <div className="rounded-xl bg-[#0f121b] border border-slate-800 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="py-3 px-4">Código PRO</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Validade</th>
              <th className="py-3 px-4">Observação</th>
              <th className="py-3 px-4">Ativado por</th>
              <th className="py-3 px-4 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {filteredKeys.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  Nenhum código encontrado para este filtro.
                </td>
              </tr>
            ) : (
              filteredKeys.map((item) => (
                <tr key={item.code} className="hover:bg-[#131724]">
                  <td className="py-3 px-4 font-mono tabular-nums font-bold text-white whitespace-nowrap">
                    {item.code}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap font-semibold">
                    {item.status === 'available' && (
                      <span className="text-emerald-400">Disponível</span>
                    )}
                    {item.status === 'redeemed' && (
                      <span className="text-purple-300">Ativado</span>
                    )}
                    {item.status === 'revoked' && (
                      <span className="text-rose-400">Revogado</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                    {formatLicenseDuration(item.durationType)}
                  </td>
                  <td className="py-3 px-4 text-slate-400 max-w-[200px] truncate" title={item.note}>
                    {item.note || '—'}
                  </td>
                  <td className="py-3 px-4 text-slate-300 font-mono text-[11px]">
                    {item.redeemedByEmail ? (
                      <div>
                        <div>{item.redeemedByEmail}</div>
                        {item.redeemedAtMs > 0 && (
                          <div className="text-[10px] text-slate-500">
                            {new Date(item.redeemedAtMs).toLocaleString('pt-BR')}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopy(item.code)}
                        className="px-2 py-1 rounded bg-[#161a27] hover:bg-[#20263a] border border-slate-700 text-slate-200 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        title="Copiar código"
                      >
                        {copiedCode === item.code ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedCode === item.code ? 'Copiado' : 'Copiar'}</span>
                      </button>

                      {item.status !== 'revoked' && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(item.code)}
                          className="p-1.5 rounded bg-[#1a131c] hover:bg-amber-600/80 border border-amber-500/30 text-amber-300 hover:text-white cursor-pointer"
                          title="Revogar código"
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {item.status === 'available' && (
                        <button
                          type="button"
                          onClick={() => void handleDelete(item.code)}
                          className="p-1.5 rounded bg-[#1a131c] hover:bg-rose-600/80 border border-rose-500/30 text-rose-300 hover:text-white cursor-pointer"
                          title="Excluir código não usado"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
