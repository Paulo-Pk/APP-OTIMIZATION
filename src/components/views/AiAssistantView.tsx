import React, { useState, useEffect, useRef } from 'react';
import {
  Brain,
  Send,
  Sparkles,
  Bot,
  User,
  Trash2,
  Settings,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import { HardwareTelemetry } from '../../types';
import { useI18n } from '../../i18n';
import { useUserProfile, AssistantChatMessage } from '../../contexts/UserProfileContext';
import { nativeBridge } from '../../services/nativeBridge';

interface AiAssistantViewProps {
  telemetry: HardwareTelemetry;
}

const USAGE_FOCUS_LABELS: Record<string, string> = {
  competitive_gaming: 'Jogos Competitivos / eSports (1% Low & Latência)',
  aaa_gaming: 'Jogos AAA & Estabilidade Térmica GPU/VRAM',
  work_creation: 'Trabalho, Edição & Multitarefa',
  balanced: 'Equilibrado Diário',
};

const CLOUD_AI_ENDPOINTS = [
  'https://ais-dev-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/api/ai/diagnose',
  'https://ais-pre-rhttoc5nxfhhjlswhbk4ld-678459138200.us-east1.run.app/api/ai/diagnose',
];

async function fetchJsonWithTimeout(url: string, body: string, timeoutMs = 42000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export const AiAssistantView: React.FC<AiAssistantViewProps> = ({ telemetry }) => {
  const { t } = useI18n();
  const {
    profile,
    openProfileModal,
    signInWithGoogle,
    isSigningIn,
    chatHistory,
    appendChatMessage,
    clearChatHistory,
  } = useUserProfile();

  const [input, setInput] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isDesktopAgentConnected, setIsDesktopAgentConnected] = useState<boolean>(
    nativeBridge.getStatus().isConnected
  );
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsub = nativeBridge.subscribe((status) => {
      setIsDesktopAgentConnected(status.isConnected);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (chatHistory.length === 0) {
      void appendChatMessage({
        role: 'assistant',
        text: t.aiAssistant.initialGreeting,
        timestamp: t.common.now,
      });
    }
  }, []);

  const messages: AssistantChatMessage[] =
    chatHistory.length > 0
      ? chatHistory
      : [
          {
            role: 'assistant',
            text: t.aiAssistant.initialGreeting,
            timestamp: t.common.now,
          },
        ];

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isLoading]);

  const quickPrompts = [
    t.aiAssistant.quickPrompt1,
    t.aiAssistant.quickPrompt2,
    t.aiAssistant.quickPrompt3,
    t.aiAssistant.quickPrompt4,
  ];

  const handleSendMessage = async (customText?: string, isRetry = false) => {
    const textToSend = (customText ?? input).trim();
    if (!textToSend || isLoading) return;

    // Build clean history BEFORE appending the new turn (exclude initial greeting & previous errors)
    const conversationHistory = messages
      .filter((m, idx) => !(idx === 0 && m.role === 'assistant') && !m.isError)
      .slice(-10)
      .map((m) => ({
        role: m.role,
        text: m.text.slice(0, 2500),
      }));

    if (!isRetry) {
      const userMsg: AssistantChatMessage = {
        role: 'user',
        text: textToSend,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      void appendChatMessage(userMsg);
      if (!customText) setInput('');
    }

    setIsLoading(true);

    // Compact telemetry snapshot (< 1 KB) so multi-turn payloads never exceed server limits
    const compactHardware = {
      cpu: {
        name: telemetry.cpu?.name || '',
        load: telemetry.cpu?.load ?? 0,
        temperature: telemetry.cpu?.temperature ?? 0,
        temperatureAvailable: Boolean(telemetry.cpu?.temperatureAvailable),
        pawnIoDriverInstalled: telemetry.cpu?.pawnIoDriverInstalled,
      },
      gpu: {
        name: telemetry.gpu?.name || '',
        load: telemetry.gpu?.utilization ?? 0,
        temperature: telemetry.gpu?.temperature ?? 0,
        temperatureAvailable: Boolean(telemetry.gpu?.temperatureAvailable),
      },
      ram: {
        usedGB: telemetry.ram?.usedGB ?? 0,
        totalGB: telemetry.ram?.totalGB ?? 0,
        percentage: telemetry.ram?.percentage ?? 0,
      },
    };

    const payload = {
      hardwareData: compactHardware,
      userQuestion: textToSend,
      chatHistory: conversationHistory,
      userProfile: profile.isConnected
        ? {
            displayName: profile.displayName,
            usageFocus: USAGE_FOCUS_LABELS[profile.usageFocus] || profile.usageFocus,
            favoriteGames: profile.favoriteGames,
            hardwareNotes: profile.hardwareNotes,
            assistantCustomInstructions: profile.assistantCustomInstructions,
            isGoogleAuthenticated: profile.isGoogleAuthenticated,
          }
        : null,
    };

    const serializedPayload = JSON.stringify(payload);

    try {
      let replyText = '';
      let cloudErrorText = '';
      let reachedCloudEndpoint = false;

      const isVirtualDesktopHost =
        typeof window !== 'undefined' &&
        window.location.hostname.toLowerCase() === 'app.pccontrol.local';

      const aiEndpoints = isVirtualDesktopHost
        ? CLOUD_AI_ENDPOINTS
        : ['/api/ai/diagnose', ...CLOUD_AI_ENDPOINTS];

      for (const endpoint of aiEndpoints) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const { ok, status, data } = await fetchJsonWithTimeout(
              endpoint,
              serializedPayload,
              42000
            );
            if (ok && data?.success && data?.response) {
              replyText = data.response;
              reachedCloudEndpoint = true;
              break;
            }
            if (data?.response) {
              cloudErrorText = data.response;
              reachedCloudEndpoint = true;
            }
            // Retry once on transient 5xx responses
            if (status >= 500 && attempt === 0) {
              await new Promise((r) => setTimeout(r, 800));
              continue;
            }
            break;
          } catch {
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 700));
              continue;
            }
          }
        }
        if (replyText) break;
      }

      // Only fall back to local Windows C# Agent when cloud AI could not be reached at all
      if (!replyText && !reachedCloudEndpoint && nativeBridge.getStatus().isConnected) {
        const localResult = await nativeBridge.askLocalAssistant(payload);
        if (localResult?.success && localResult.response) {
          replyText = localResult.response;
        }
      }

      if (!replyText) {
        await appendChatMessage({
          role: 'assistant',
          text:
            cloudErrorText ||
            t.aiAssistant.genericError ||
            'Não foi possível obter resposta da IA nesta tentativa. Clique em "Tentar novamente" abaixo.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isError: true,
          retryQuestion: textToSend,
        });
      } else {
        await appendChatMessage({
          role: 'assistant',
          text: replyText,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
      }
    } catch {
      await appendChatMessage({
        role: 'assistant',
        text: 'A conexão com a IA oscilou nesta tentativa. Clique em "Tentar novamente" abaixo.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isError: true,
        retryQuestion: textToSend,
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-4 animate-fade-in flex flex-col h-[calc(100vh-140px)]">
      {/* Top Banner */}
      <div className="p-4 rounded-xl bg-gradient-to-r from-[#171228] via-[#1a1430] to-[#0f111a] border border-purple-900/40 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <Brain className="w-4 h-4" /> {t.aiAssistant.subtitle}
          </div>
          <h1 className="text-lg font-black text-white mt-0.5">{t.aiAssistant.title}</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {profile.isConnected ? (
            <div className="flex items-center gap-2 bg-[#0c0e17] px-3 py-1.5 rounded-lg border border-emerald-500/40 text-xs">
              {profile.photoURL ? (
                <img
                  src={profile.photoURL}
                  alt={profile.displayName}
                  referrerPolicy="no-referrer"
                  className="w-4 h-4 rounded-full object-cover"
                />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              <span className="text-emerald-300 font-semibold">Perfil: {profile.displayName}</span>
              <button
                onClick={openProfileModal}
                className="text-purple-400 hover:text-purple-200 ml-1 cursor-pointer"
                title="Configurar Perfil Pessoal"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-[#0c0e17] px-3 py-1.5 rounded-lg border border-purple-900/50 text-xs">
              <button
                onClick={() => void signInWithGoogle()}
                disabled={isSigningIn}
                className="text-purple-300 hover:text-white font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <User className="w-3.5 h-3.5 text-purple-400" />
                <span>{isSigningIn ? 'Conectando Google...' : 'Entrar com Google'}</span>
              </button>
              <span className="text-slate-600">·</span>
              <button
                onClick={openProfileModal}
                className="text-slate-400 hover:text-purple-300 underline cursor-pointer text-[11px]"
              >
                Perfil
              </button>
            </div>
          )}

          {chatHistory.length > 1 && (
            <button
              onClick={() => void clearChatHistory(t.aiAssistant.initialGreeting, t.common.now)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0c0e17] hover:bg-[#161a27] border border-slate-800 text-slate-400 hover:text-rose-300 text-xs flex items-center gap-1 cursor-pointer transition-colors"
              title="Limpar histórico de conversa"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Limpar</span>
            </button>
          )}

          <div className="flex items-center gap-2 text-xs text-purple-300 font-mono bg-[#0c0e17] px-3 py-1.5 rounded-lg border border-purple-900/50">
            <Sparkles className="w-3.5 h-3.5 text-purple-400" />
            <span>
              {isDesktopAgentConnected ? 'Gemini AI · Telemetria Real' : 'Gemini AI'}
            </span>
          </div>
        </div>
      </div>

      {/* Chat Messages Log */}
      <div className="flex-1 bg-[#0a0c13] rounded-xl border border-slate-800/80 p-4 overflow-y-auto space-y-4">
        {messages.map((msg, idx) => {
          const isAssistant = msg.role === 'assistant';
          return (
            <div
              key={msg.id || idx}
              className={`flex gap-3 max-w-3xl ${isAssistant ? '' : 'ml-auto flex-row-reverse'}`}
            >
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold overflow-hidden ${
                  isAssistant
                    ? msg.isError
                      ? 'bg-rose-900/60 text-rose-300 border border-rose-500/40'
                      : 'bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm'
                    : 'bg-slate-700 text-slate-200'
                }`}
              >
                {isAssistant ? (
                  <Bot className="w-4 h-4" />
                ) : profile.photoURL ? (
                  <img
                    src={profile.photoURL}
                    alt={profile.displayName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <User className="w-4 h-4" />
                )}
              </div>

              <div className="space-y-1.5">
                <div
                  className={`p-3.5 rounded-xl text-xs leading-relaxed ${
                    isAssistant
                      ? msg.isError
                        ? 'bg-rose-950/30 text-rose-200 border border-rose-500/30'
                        : 'bg-[#121624] text-slate-200 border border-purple-900/30'
                      : 'bg-purple-600 text-white'
                  }`}
                >
                  <div className="whitespace-pre-wrap">{msg.text}</div>
                  {msg.isError && msg.retryQuestion && (
                    <button
                      onClick={() => void handleSendMessage(msg.retryQuestion, true)}
                      disabled={isLoading}
                      className="mt-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Tentar novamente</span>
                    </button>
                  )}
                </div>
                <div
                  className={`text-[10px] text-slate-500 font-mono px-1 ${
                    isAssistant ? '' : 'text-right'
                  }`}
                >
                  {msg.timestamp}
                </div>
              </div>
            </div>
          );
        })}

        {isLoading && (
          <div className="flex gap-3 max-w-md">
            <div className="w-7 h-7 rounded-lg bg-purple-600/30 flex items-center justify-center text-purple-400 shrink-0">
              <Sparkles className="w-4 h-4 animate-spin" />
            </div>
            <div className="p-3 bg-[#121624] rounded-xl text-xs text-purple-300 font-mono flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-purple-400 animate-ping" />
              <span>{t.aiAssistant.analyzingNotice}</span>
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Suggested Quick Prompts */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 shrink-0">
        {quickPrompts.map((qp, i) => (
          <button
            key={i}
            onClick={() => handleSendMessage(qp)}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-lg bg-[#101320] hover:bg-[#181d30] border border-slate-800 text-[11px] text-slate-300 hover:text-white whitespace-nowrap cursor-pointer transition-colors"
          >
            {qp}
          </button>
        ))}
      </div>

      {/* Message Input Box */}
      <div className="flex gap-2 shrink-0">
        <input
          type="text"
          placeholder={t.aiAssistant.inputPlaceholder}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSendMessage();
          }}
          disabled={isLoading}
          className="flex-1 bg-[#0a0c13] border border-slate-800 rounded-xl px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
        />

        <button
          onClick={() => handleSendMessage()}
          disabled={isLoading || !input.trim()}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs uppercase tracking-wider shadow-lg shadow-purple-600/30 transition-all cursor-pointer border border-purple-400/40 disabled:opacity-50 flex items-center gap-2"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{t.aiAssistant.sendButton}</span>
        </button>
      </div>
    </div>
  );
};
