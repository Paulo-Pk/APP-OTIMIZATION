import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Keyboard as KeyboardIcon,
  Mouse,
  Monitor,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';
import { DisplayMonitorEntry, PeripheralInventory } from '../../types';

export const PeripheralTestView: React.FC = () => {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<'keyboard' | 'mouse' | 'monitor'>('keyboard');

  // DETECTED HARDWARE INVENTORY
  const [peripherals, setPeripherals] = useState<PeripheralInventory | null>(null);
  const [displayInfo, setDisplayInfo] = useState<{
    available: boolean;
    nativeRefreshRateHz: number | null;
    monitorName?: string;
    resolution?: string;
    width?: number;
    height?: number;
    bitsPerPel?: number;
    manufacturer?: string;
    adapterName?: string;
    monitors?: DisplayMonitorEntry[];
  }>({ available: false, nativeRefreshRateHz: null });
  const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);

  const loadDetectedHardware = useCallback(async () => {
    setIsRefreshingDevices(true);
    try {
      const [info, inv] = await Promise.all([
        nativeBridge.fetchDisplayInfo(),
        nativeBridge.fetchConnectedPeripherals(),
      ]);
      setDisplayInfo(info);
      setPeripherals(inv);
    } finally {
      setIsRefreshingDevices(false);
    }
  }, []);

  useEffect(() => {
    void loadDetectedHardware();
    const unsub = nativeBridge.subscribe((status) => {
      if (status.isConnected) void loadDetectedHardware();
    });
    return unsub;
  }, [loadDetectedHardware]);

  // KEYBOARD STATE
  const [pressedKeys, setPressedKeys] = useState<Set<string>>(new Set());
  const [historyKeys, setHistoryKeys] = useState<string[]>([]);

  const handleKeyboardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const code = e.code;
    setPressedKeys((prev) => new Set(prev).add(code));
    setHistoryKeys((prev) => [code, ...prev.slice(0, 19)]);
  };

  const resetKeyboard = () => {
    setPressedKeys(new Set());
    setHistoryKeys([]);
  };

  // MOUSE STATE
  const [mouseButtons, setMouseButtons] = useState<{ left: boolean; right: boolean; middle: boolean }>({
    left: false,
    right: false,
    middle: false,
  });
  const [mouseClicksCount, setMouseClicksCount] = useState<number>(0);
  const [mousePollingRate, setMousePollingRate] = useState<number>(0);
  const [mouseMoveCount, setMouseMoveCount] = useState<number>(0);
  const [mouseWheelCount, setMouseWheelCount] = useState<number>(0);
  const [clickDurationMs, setClickDurationMs] = useState<number | null>(null);

  const lastMouseTimeRef = useRef<number>(performance.now());
  const mouseIntervalsRef = useRef<number[]>([]);
  const mouseDownTimestampRef = useRef<number | null>(null);

  const handleMouseMove = () => {
    const now = performance.now();
    setMouseMoveCount((count) => count + 1);
    const dt = now - lastMouseTimeRef.current;
    lastMouseTimeRef.current = now;
    if (dt > 0.5 && dt < 100) {
      mouseIntervalsRef.current.push(dt);
      if (mouseIntervalsRef.current.length > 25) {
        mouseIntervalsRef.current.shift();
        const avgDt = mouseIntervalsRef.current.reduce((a, b) => a + b, 0) / mouseIntervalsRef.current.length;
        const hz = Math.round(1000 / avgDt);
        setMousePollingRate(hz);
      }
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    mouseDownTimestampRef.current = performance.now();
    setMouseClicksCount((prev) => prev + 1);
    if (e.button === 0) setMouseButtons((b) => ({ ...b, left: true }));
    if (e.button === 1) setMouseButtons((b) => ({ ...b, middle: true }));
    if (e.button === 2) setMouseButtons((b) => ({ ...b, right: true }));
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    e.preventDefault();
    if (mouseDownTimestampRef.current !== null) {
      const duration = performance.now() - mouseDownTimestampRef.current;
      setClickDurationMs(parseFloat(duration.toFixed(1)));
      mouseDownTimestampRef.current = null;
    }
    if (e.button === 0) setMouseButtons((b) => ({ ...b, left: false }));
    if (e.button === 1) setMouseButtons((b) => ({ ...b, middle: false }));
    if (e.button === 2) setMouseButtons((b) => ({ ...b, right: false }));
  };

  // MONITOR STATE
  const [browserRafFps, setBrowserRafFps] = useState<number>(60);
  const [fullscreenColor, setFullscreenColor] = useState<string | null>(null);

  useEffect(() => {
    let frameTimes: number[] = [];
    let lastTime = performance.now();
    let animId: number;

    const countFrames = (now: number) => {
      const delta = now - lastTime;
      lastTime = now;
      if (delta > 0) frameTimes.push(delta);
      if (frameTimes.length > 50) {
        frameTimes.shift();
        const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
        const fps = Math.round(1000 / avg);
        if (fps >= 30 && fps <= 540) {
          setBrowserRafFps(fps);
        }
      }
      animId = requestAnimationFrame(countFrames);
    };

    animId = requestAnimationFrame(countFrames);
    return () => cancelAnimationFrame(animId);
  }, []);

  const keyboardRows = [
    ['Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
    ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace'],
    ['Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
    ['CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Enter'],
    ['ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight'],
    ['ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight', 'MetaRight', 'ControlRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'],
  ];

  // Physical vs CSS screen resolution calculation
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const detectedMonitors = (displayInfo.monitors && displayInfo.monitors.length > 0)
    ? displayInfo.monitors
    : (peripherals?.monitors || []);
  const primaryMonitor = detectedMonitors.find((m) => m.isPrimary) || detectedMonitors[0];

  const realWidth = displayInfo.width || primaryMonitor?.width || Math.round(window.screen.width * dpr);
  const realHeight = displayInfo.height || primaryMonitor?.height || Math.round(window.screen.height * dpr);
  const realResolutionLabel =
    displayInfo.width && displayInfo.height
      ? `${displayInfo.width} x ${displayInfo.height}`
      : primaryMonitor && primaryMonitor.width > 0 && primaryMonitor.height > 0
      ? `${primaryMonitor.width} x ${primaryMonitor.height}`
      : displayInfo.resolution
      ? displayInfo.resolution.replace('x', ' x ')
      : `${realWidth} x ${realHeight}`;

  const resolutionSourceNote =
    displayInfo.available || (primaryMonitor && primaryMonitor.width > 0)
      ? 'Resolução nativa Win32'
      : dpr !== 1
      ? `Estimada (${window.screen.width}x${window.screen.height} CSS × ${Math.round(dpr * 100)}%)`
      : 'Reportada pelo navegador';

  const realRefreshRate = displayInfo.nativeRefreshRateHz || primaryMonitor?.refreshRateHz || null;
  const realColorBits = displayInfo.bitsPerPel || primaryMonitor?.bitsPerPel || window.screen.colorDepth;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-5 rounded-xl bg-gradient-to-r from-[#121522] via-[#161a29] to-[#0f111a] border border-purple-900/30">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-purple-400 font-bold">
            <KeyboardIcon className="w-4 h-4" /> {t.peripherals.subtitle}
          </div>
          <h1 className="text-xl font-black text-white mt-0.5">{t.peripherals.title}</h1>
          <p className="text-xs text-slate-400 mt-1 max-w-xl leading-relaxed">
            Identifique teclado, mouse e monitor conectados no Windows e teste teclas, cliques e pixels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDetectedHardware()}
            disabled={isRefreshingDevices}
            className="px-3 py-1.5 rounded-lg bg-[#151926] hover:bg-[#1e2438] border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-purple-400 ${isRefreshingDevices ? 'animate-spin' : ''}`} />
            <span>Atualizar dispositivos</span>
          </button>

          <div className="flex items-center gap-1 p-1 bg-[#0a0c13] rounded-lg border border-slate-800 text-xs">
            <button
              onClick={() => setActiveTab('keyboard')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold cursor-pointer transition-colors ${
                activeTab === 'keyboard' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <KeyboardIcon className="w-3.5 h-3.5" /> {t.peripherals.tabKeyboard}
            </button>
            <button
              onClick={() => setActiveTab('mouse')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold cursor-pointer transition-colors ${
                activeTab === 'mouse' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Mouse className="w-3.5 h-3.5" /> {t.peripherals.tabMouse}
            </button>
            <button
              onClick={() => setActiveTab('monitor')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold cursor-pointer transition-colors ${
                activeTab === 'monitor' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" /> {t.peripherals.tabMonitor}
            </button>
          </div>
        </div>
      </div>

      {/* 1. KEYBOARD TAB */}
      {activeTab === 'keyboard' && (
        <div className="space-y-4">
          {/* Detected Keyboard Hardware Card */}
          <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                <KeyboardIcon className="w-4 h-4 text-purple-400" />
                Teclado(s) detectado(s) no Windows
              </span>
              <span className="text-[11px] font-mono text-slate-500">
                {peripherals?.keyboards?.length ? `${peripherals.keyboards.length} dispositivo(s)` : 'WMI / HID'}
              </span>
            </div>

            {peripherals && peripherals.keyboards.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {peripherals.keyboards.map((kb, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate" title={kb.name}>{kb.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {kb.manufacturer} · {kb.connectionType}
                      </div>
                    </div>
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                {nativeBridge.getStatus().isConnected
                  ? 'Nenhum teclado identificado pelo WMI nesta consulta. Clique em Atualizar dispositivos.'
                  : 'Conecte o Agente Windows Local para identificar o modelo do teclado.'}
              </p>
            )}
          </div>

          <div
            className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4"
            tabIndex={0}
            onKeyDown={handleKeyboardKeyDown}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
              <div>
                <span className="font-bold text-white uppercase tracking-wider">
                  {t.peripherals.keyboardTitle}
                </span>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Clique nesta área e pressione as teclas para vê-las acender.
                </p>
              </div>
              <button
                onClick={resetKeyboard}
                className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer flex items-center gap-1.5 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" /> {t.peripherals.resetKeyboard}
              </button>
            </div>

            <div className="space-y-2 p-3 bg-[#0a0c13] rounded-xl border border-slate-900 overflow-x-auto outline-none focus:border-purple-500/60">
              {keyboardRows.map((row, rIdx) => (
                <div key={rIdx} className="flex gap-1.5 justify-center min-w-[700px]">
                  {row.map((code) => {
                    const isTested = pressedKeys.has(code);
                    const cleanLabel = code
                      .replace('Key', '')
                      .replace('Digit', '')
                      .replace('Arrow', '↑')
                      .replace('Left', ' L')
                      .replace('Right', ' R');

                    return (
                      <div
                        key={code}
                        className={`h-9 px-2.5 rounded flex items-center justify-center font-mono text-[11px] font-bold transition-all select-none ${
                          isTested
                            ? 'bg-purple-600 text-white shadow-md shadow-purple-600/50 border border-purple-400'
                            : 'bg-[#151824] text-slate-400 border border-slate-800'
                        } ${code === 'Space' ? 'w-48' : code === 'Backspace' || code === 'Enter' || code === 'ShiftLeft' ? 'w-20' : 'min-w-9'}`}
                      >
                        {cleanLabel}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center text-xs font-mono text-slate-400 pt-1">
              <span>{t.peripherals.keysTested} {pressedKeys.size} / ~104</span>
              <span>{t.peripherals.lastKeyPressed} {historyKeys[0] || t.common.none}</span>
            </div>
          </div>
        </div>
      )}

      {/* 2. MOUSE TAB */}
      {activeTab === 'mouse' && (
        <div className="space-y-4">
          {/* Detected Mouse Hardware Card */}
          <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                <Mouse className="w-4 h-4 text-purple-400" />
                Mouse(s) / Touchpad detectado(s) no Windows
              </span>
              <span className="text-[11px] font-mono text-slate-500">
                {peripherals?.mice?.length ? `${peripherals.mice.length} dispositivo(s)` : 'WMI / HID'}
              </span>
            </div>

            {peripherals && peripherals.mice.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {peripherals.mice.map((m, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold text-white truncate" title={m.name}>{m.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {m.manufacturer} · {m.connectionType}
                      </div>
                    </div>
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                {nativeBridge.getStatus().isConnected
                  ? 'Nenhum mouse identificado pelo WMI nesta consulta. Clique em Atualizar dispositivos.'
                  : 'Conecte o Agente Windows Local para identificar o modelo do mouse.'}
              </p>
            )}
          </div>

          <div
            onMouseMove={handleMouseMove}
            onMouseDown={handleMouseDown}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => setMouseButtons({ left: false, right: false, middle: false })}
            onWheel={() => setMouseWheelCount((count) => count + 1)}
            onContextMenu={(e) => e.preventDefault()}
            className="p-6 rounded-xl bg-[#0f121b] border border-slate-800 space-y-5 select-none"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
              <span className="font-bold text-white uppercase tracking-wider">
                {t.peripherals.mouseAreaTitle}
              </span>
              <span className="text-slate-400 font-mono">{t.peripherals.mouseClicks} {mouseClicksCount}</span>
            </div>

            <div className="min-h-[140px] rounded-xl border border-dashed border-purple-500/50 bg-gradient-to-br from-[#151329] to-[#0a0c13] flex flex-col items-center justify-center gap-2 text-center px-4">
              <Mouse className="w-8 h-8 text-purple-300" />
              <strong className="text-sm text-white">Área de teste do mouse</strong>
              <span className="text-xs text-slate-400">Mova o cursor, clique com os três botões e gire o scroll aqui</span>
              <span className="text-[11px] font-mono text-purple-300">{mouseMoveCount} movimentos · {mouseWheelCount} giros</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-center">
              <div className="p-5 rounded-xl bg-[#0a0c13] border border-slate-800 space-y-2">
                <span className="text-xs text-slate-500 uppercase font-bold">{t.peripherals.pollingRateTitle}</span>
                <div className="text-3xl font-black font-mono tabular-nums text-purple-400">
                  {mousePollingRate > 0 ? `~${mousePollingRate} Hz` : '—'}
                </div>
                <span className="text-[11px] text-slate-400 block">
                  {mousePollingRate > 0 ? 'Frequência de eventos recebidos pela janela' : 'Mova o mouse na área acima'}
                </span>
              </div>

              <div className="p-5 rounded-xl bg-[#0a0c13] border border-slate-800 space-y-2">
                <span className="text-xs text-slate-500 uppercase font-bold">{t.peripherals.mouseButtonsTitle}</span>
                <div className="flex justify-center gap-2 pt-1">
                  <span className={`px-3 py-1 rounded text-xs font-bold ${mouseButtons.left ? 'bg-emerald-500 text-white' : 'bg-slate-800 text-slate-500'}`}>
                    LMB
                  </span>
                  <span className={`px-3 py-1 rounded text-xs font-bold ${mouseButtons.middle ? 'bg-emerald-500 text-white' : 'bg-slate-800 text-slate-500'}`}>
                    Wheel
                  </span>
                  <span className={`px-3 py-1 rounded text-xs font-bold ${mouseButtons.right ? 'bg-emerald-500 text-white' : 'bg-slate-800 text-slate-500'}`}>
                    RMB
                  </span>
                </div>
                <span className="text-[11px] text-slate-400 block">{t.peripherals.clickToTest}</span>
              </div>

              <div className="p-5 rounded-xl bg-[#0a0c13] border border-slate-800 space-y-2">
                <span className="text-xs text-slate-500 uppercase font-bold">{t.peripherals.clickLatencyTitle}</span>
                <div className="text-3xl font-black font-mono tabular-nums text-emerald-400">
                  {clickDurationMs !== null ? `${clickDurationMs} ms` : '—'}
                </div>
                <span className="text-[11px] text-slate-400 block">
                  {clickDurationMs !== null ? 'Tempo de pressionamento do clique' : t.peripherals.clickDurationInstruction}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. MONITOR TAB */}
      {activeTab === 'monitor' && (
        <div className="space-y-4">
          {/* Detected Monitor(s) Hardware Card */}
          <div className="p-4 rounded-xl bg-[#0f121b] border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                <Monitor className="w-4 h-4 text-purple-400" />
                Monitor(es) / Tela detectada no Windows
              </span>
              <span className="text-[11px] font-mono text-slate-500">
                {detectedMonitors.length > 0 ? `${detectedMonitors.length} tela(s) · EDID / Win32` : 'Win32 Display'}
              </span>
            </div>

            {detectedMonitors.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {detectedMonitors.map((mon, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-lg bg-[#0a0c13] border border-slate-800 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-bold text-white flex items-center gap-2">
                        <span className="truncate">{mon.monitorModel}</span>
                        {mon.isPrimary && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 shrink-0">
                            Principal
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {[mon.manufacturer, mon.adapterName].filter(Boolean).join(' · ') || mon.deviceName}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-white font-bold">
                        {mon.width > 0 && mon.height > 0 ? `${mon.width} x ${mon.height}` : mon.resolution}
                      </div>
                      <div className="text-[11px] text-emerald-400 font-semibold">
                        {mon.refreshRateHz > 0 ? `${mon.refreshRateHz} Hz` : '—'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : displayInfo.monitorName ? (
              <div className="p-3 rounded-lg bg-[#0a0c13] border border-slate-800 text-xs">
                <div className="font-bold text-white">{displayInfo.monitorName}</div>
                {displayInfo.adapterName && (
                  <div className="text-[11px] text-slate-400">{displayInfo.adapterName}</div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Conecte o Agente Windows Local para ler o modelo EDID real do monitor e a taxa de atualização nativa.
              </p>
            )}
          </div>

          <div className="p-5 rounded-xl bg-[#0f121b] border border-slate-800 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
              <span className="font-bold text-white uppercase tracking-wider">
                {t.peripherals.monitorTitle}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-slate-400">Taxa nativa do painel:</span>
                {realRefreshRate !== null ? (
                  <span className="text-emerald-400 font-mono font-bold">{realRefreshRate} Hz</span>
                ) : (
                  <span className="text-amber-400 font-mono font-semibold">
                    Aguardando agente
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
              <div className="p-3 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-0.5">
                <span className="text-slate-500 block text-[10px] uppercase font-sans">Resolução Real</span>
                <span className="text-white font-bold text-sm block">{realResolutionLabel}</span>
                <span className="text-[10px] text-slate-500 font-sans block">{resolutionSourceNote}</span>
              </div>
              <div className="p-3 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-0.5">
                <span className="text-slate-500 block text-[10px] uppercase font-sans">Taxa de Atualização</span>
                <span className="text-emerald-400 font-bold text-sm block">
                  {realRefreshRate !== null ? `${realRefreshRate} Hz` : `~${browserRafFps} Hz`}
                </span>
                <span className="text-[10px] text-slate-500 font-sans block">
                  {realRefreshRate !== null ? `Janela rAF: ~${browserRafFps} FPS` : 'Estimativa rAF do navegador'}
                </span>
              </div>
              <div className="p-3 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-0.5">
                <span className="text-slate-500 block text-[10px] uppercase font-sans">{t.peripherals.colorDepth}</span>
                <span className="text-white font-bold text-sm block">{realColorBits}-bit</span>
                <span className="text-[10px] text-slate-500 font-sans block">
                  {displayInfo.bitsPerPel ? 'Reportado pelo Windows' : 'Reportado pelo navegador'}
                </span>
              </div>
              <div className="p-3 bg-[#0a0c13] rounded-lg border border-slate-800 space-y-0.5">
                <span className="text-slate-500 block text-[10px] uppercase font-sans">{t.peripherals.dpiScale}</span>
                <span className="text-white font-bold text-sm block">{Math.round(dpr * 100)}%</span>
                <span className="text-[10px] text-slate-500 font-sans block">Escala de texto do Windows</span>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <span className="text-xs font-bold text-slate-300 uppercase block">
                {t.peripherals.deadPixelTitle}
              </span>
              <div className="flex flex-wrap gap-2">
                {[
                  { name: t.peripherals.patternBlack, color: '#000000' },
                  { name: t.peripherals.patternWhite, color: '#ffffff' },
                  { name: t.peripherals.patternRed, color: '#ff0000' },
                  { name: t.peripherals.patternGreen, color: '#00ff00' },
                  { name: t.peripherals.patternBlue, color: '#0000ff' },
                ].map((pattern) => (
                  <button
                    key={pattern.name}
                    onClick={() => setFullscreenColor(pattern.color)}
                    className="px-3 py-2 rounded-lg text-xs font-bold border border-slate-700 hover:border-purple-400 text-white cursor-pointer transition-colors"
                    style={{ backgroundColor: pattern.color === '#ffffff' ? '#333' : pattern.color }}
                  >
                    {pattern.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen color modal */}
      {fullscreenColor && (
        <div
          onClick={() => setFullscreenColor(null)}
          className="fixed inset-0 z-50 flex items-center justify-center cursor-pointer"
          style={{ backgroundColor: fullscreenColor }}
        >
          <div className="bg-black/80 px-4 py-2 rounded text-white text-xs font-bold backdrop-blur-md opacity-70 hover:opacity-100 transition-opacity">
            {t.peripherals.clickToExit}
          </div>
        </div>
      )}
    </div>
  );
};
