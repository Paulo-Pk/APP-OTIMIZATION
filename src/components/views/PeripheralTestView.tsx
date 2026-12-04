import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Keyboard,
  Mouse,
  Monitor,
  RotateCcw,
  Maximize2,
  AlertTriangle,
  RefreshCw,
  Cpu,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { nativeBridge } from '../../services/nativeBridge';
import { DisplayMonitorEntry, PeripheralInventory } from '../../types';

type KeyboardStandard = 'ABNT2' | 'ANSI';
type KeyboardSize = '100%' | 'TKL' | '75%' | '60%';

interface KeySpec {
  code: string;
  label: string;
  w?: number; // relative flex width unit (default 1)
}

function buildMainBlockRows(standard: KeyboardStandard, size: KeyboardSize): KeySpec[][] {
  const fRow: KeySpec[] = [
    { code: 'Escape', label: 'ESC', w: 1.1 },
    { code: 'F1', label: 'F1' },
    { code: 'F2', label: 'F2' },
    { code: 'F3', label: 'F3' },
    { code: 'F4', label: 'F4' },
    { code: 'F5', label: 'F5' },
    { code: 'F6', label: 'F6' },
    { code: 'F7', label: 'F7' },
    { code: 'F8', label: 'F8' },
    { code: 'F9', label: 'F9' },
    { code: 'F10', label: 'F10' },
    { code: 'F11', label: 'F11' },
    { code: 'F12', label: 'F12' },
  ];

  const numRow: KeySpec[] = [
    { code: 'Backquote', label: standard === 'ABNT2' ? "'" : '`' },
    { code: 'Digit1', label: '1' },
    { code: 'Digit2', label: '2' },
    { code: 'Digit3', label: '3' },
    { code: 'Digit4', label: '4' },
    { code: 'Digit5', label: '5' },
    { code: 'Digit6', label: '6' },
    { code: 'Digit7', label: '7' },
    { code: 'Digit8', label: '8' },
    { code: 'Digit9', label: '9' },
    { code: 'Digit0', label: '0' },
    { code: 'Minus', label: '-' },
    { code: 'Equal', label: '=' },
    { code: 'Backspace', label: 'BKSP', w: 2 },
  ];

  const topRow: KeySpec[] = [
    { code: 'Tab', label: 'TAB', w: 1.5 },
    { code: 'KeyQ', label: 'Q' },
    { code: 'KeyW', label: 'W' },
    { code: 'KeyE', label: 'E' },
    { code: 'KeyR', label: 'R' },
    { code: 'KeyT', label: 'T' },
    { code: 'KeyY', label: 'Y' },
    { code: 'KeyU', label: 'U' },
    { code: 'KeyI', label: 'I' },
    { code: 'KeyO', label: 'O' },
    { code: 'KeyP', label: 'P' },
    { code: 'BracketLeft', label: standard === 'ABNT2' ? '´' : '[' },
    { code: 'BracketRight', label: standard === 'ABNT2' ? '[' : ']' },
    ...(standard === 'ANSI'
      ? [{ code: 'Backslash', label: '\\', w: 1.5 }]
      : [{ code: 'Enter', label: 'ENTER', w: 1.5 }]),
  ];

  const homeRow: KeySpec[] = [
    { code: 'CapsLock', label: 'CAPS', w: 1.75 },
    { code: 'KeyA', label: 'A' },
    { code: 'KeyS', label: 'S' },
    { code: 'KeyD', label: 'D' },
    { code: 'KeyF', label: 'F' },
    { code: 'KeyG', label: 'G' },
    { code: 'KeyH', label: 'H' },
    { code: 'KeyJ', label: 'J' },
    { code: 'KeyK', label: 'K' },
    { code: 'KeyL', label: 'L' },
    { code: 'Semicolon', label: standard === 'ABNT2' ? 'Ç' : ';' },
    { code: 'Quote', label: standard === 'ABNT2' ? '~' : "'" },
    ...(standard === 'ABNT2'
      ? [{ code: 'Backslash', label: ']' }]
      : []),
    { code: 'Enter', label: 'ENTER', w: standard === 'ABNT2' ? 1.4 : 2.2 },
  ];

  const shiftRow: KeySpec[] =
    standard === 'ABNT2'
      ? [
          { code: 'ShiftLeft', label: 'SHIFT', w: 1.3 },
          { code: 'IntlBackslash', label: '\\' },
          { code: 'KeyZ', label: 'Z' },
          { code: 'KeyX', label: 'X' },
          { code: 'KeyC', label: 'C' },
          { code: 'KeyV', label: 'V' },
          { code: 'KeyB', label: 'B' },
          { code: 'KeyN', label: 'N' },
          { code: 'KeyM', label: 'M' },
          { code: 'Comma', label: ',' },
          { code: 'Period', label: '.' },
          { code: 'Slash', label: ';' },
          { code: 'IntlRo', label: '/' },
          { code: 'ShiftRight', label: 'SHIFT', w: 1.8 },
        ]
      : [
          { code: 'ShiftLeft', label: 'SHIFT', w: 2.25 },
          { code: 'KeyZ', label: 'Z' },
          { code: 'KeyX', label: 'X' },
          { code: 'KeyC', label: 'C' },
          { code: 'KeyV', label: 'V' },
          { code: 'KeyB', label: 'B' },
          { code: 'KeyN', label: 'N' },
          { code: 'KeyM', label: 'M' },
          { code: 'Comma', label: ',' },
          { code: 'Period', label: '.' },
          { code: 'Slash', label: '/' },
          { code: 'ShiftRight', label: 'SHIFT', w: 2.75 },
        ];

  const bottomRow: KeySpec[] = [
    { code: 'ControlLeft', label: 'CTRL', w: 1.25 },
    { code: 'MetaLeft', label: 'WIN', w: 1.25 },
    { code: 'AltLeft', label: 'ALT', w: 1.25 },
    { code: 'Space', label: 'ESPAÇO', w: 6.2 },
    { code: 'AltRight', label: standard === 'ABNT2' ? 'ALT GR' : 'ALT', w: 1.25 },
    { code: 'MetaRight', label: 'FN', w: 1.1 },
    { code: 'ContextMenu', label: 'MENU', w: 1.1 },
    { code: 'ControlRight', label: 'CTRL', w: 1.25 },
  ];

  if (size === '60%') {
    // 60% replaces Backquote with ESC/Backquote and omits F-row
    const row1 = [{ code: 'Escape', label: 'ESC' }, ...numRow.slice(1)];
    return [row1, topRow, homeRow, shiftRow, bottomRow];
  }

  return [fRow, numRow, topRow, homeRow, shiftRow, bottomRow];
}

const NAV_TOP_ROW: KeySpec[] = [
  { code: 'PrintScreen', label: 'PRT' },
  { code: 'ScrollLock', label: 'SCR' },
  { code: 'Pause', label: 'PAU' },
];

const NAV_CLUSTER_ROWS: KeySpec[][] = [
  [
    { code: 'Insert', label: 'INS' },
    { code: 'Home', label: 'HOM' },
    { code: 'PageUp', label: 'PGU' },
  ],
  [
    { code: 'Delete', label: 'DEL' },
    { code: 'End', label: 'END' },
    { code: 'PageDown', label: 'PGD' },
  ],
];

const COMPACT_75_SIDE_COL: KeySpec[] = [
  { code: 'Delete', label: 'DEL' },
  { code: 'Home', label: 'HOM' },
  { code: 'PageUp', label: 'PGU' },
  { code: 'PageDown', label: 'PGD' },
  { code: 'End', label: 'END' },
];

function buildNumpadRows(standard: KeyboardStandard): KeySpec[][] {
  return [
    [
      { code: 'NumLock', label: 'NUM' },
      { code: 'NumpadDivide', label: '/' },
      { code: 'NumpadMultiply', label: '*' },
      { code: 'NumpadSubtract', label: '-' },
    ],
    [
      { code: 'Numpad7', label: '7' },
      { code: 'Numpad8', label: '8' },
      { code: 'Numpad9', label: '9' },
      { code: 'NumpadAdd', label: '+' },
    ],
    [
      { code: 'Numpad4', label: '4' },
      { code: 'Numpad5', label: '5' },
      { code: 'Numpad6', label: '6' },
      { code: 'NumpadAdd', label: '+' },
    ],
    [
      { code: 'Numpad1', label: '1' },
      { code: 'Numpad2', label: '2' },
      { code: 'Numpad3', label: '3' },
      { code: 'NumpadEnter', label: 'ENT' },
    ],
    [
      { code: 'Numpad0', label: '0', w: 2 },
      { code: 'NumpadDecimal', label: standard === 'ABNT2' ? ',' : '.' },
      { code: 'NumpadEnter', label: 'ENT' },
    ],
  ];
}

export const PeripheralTestView: React.FC = () => {
  const { t } = useI18n();
  const [activeSubTab, setActiveSubTab] = useState<'keyboard' | 'mouse' | 'monitor'>('keyboard');
  const [peripherals, setPeripherals] = useState<PeripheralInventory | null>(null);
  const [isLoadingPeripherals, setIsLoadingPeripherals] = useState<boolean>(false);

  // Auto-detected + manually selectable keyboard layout
  const [kbStandard, setKbStandard] = useState<KeyboardStandard>(() =>
    typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('pt') ? 'ABNT2' : 'ANSI'
  );
  const [kbSize, setKbSize] = useState<KeyboardSize>('100%');
  const [layoutAutoDetectedNote, setLayoutAutoDetectedNote] = useState<string | null>(null);

  // Keyboard Tester State
  const [pressedKeys, setPressedKeys] = useState<Set<string>>(new Set());
  const [testedKeys, setTestedKeys] = useState<Set<string>>(new Set());
  const [lastKeyInfo, setLastKeyInfo] = useState<{
    key: string;
    code: string;
    locationLabel: string;
  } | null>(null);
  const [maxSimultaneous, setMaxSimultaneous] = useState<number>(0);

  // Mouse Tester State
  const [mouseClicks, setMouseClicks] = useState({ left: 0, middle: 0, right: 0, back: 0, forward: 0 });
  const [wheelEvents, setWheelEvents] = useState({ up: 0, down: 0 });
  const [pollingRateHz, setPollingRateHz] = useState<number>(0);
  const [peakPollingRateHz, setPeakPollingRateHz] = useState<number>(0);
  const [doubleClickWarning, setDoubleClickWarning] = useState<string | null>(null);
  const lastLeftClickTime = useRef<number>(0);
  const moveTimestamps = useRef<number[]>([]);

  // Monitor Tester State
  const [activeMonitorColor, setActiveMonitorColor] = useState<string | null>(null);
  const [measuredRafHz, setMeasuredRafHz] = useState<number>(0);
  const [nativeDisplayHz, setNativeDisplayHz] = useState<number | null>(null);
  const [nativeDisplayMonitor, setNativeDisplayMonitor] = useState<string>('');
  const [nativeDisplayResolution, setNativeDisplayResolution] = useState<string>('');
  const [nativeMonitors, setNativeMonitors] = useState<DisplayMonitorEntry[]>([]);
  const [frameSkipBoxPos, setFrameSkipBoxPos] = useState<number>(0);

  const loadConnectedPeripherals = async () => {
    setIsLoadingPeripherals(true);
    try {
      const [inv, display] = await Promise.all([
        nativeBridge.fetchConnectedPeripherals(),
        nativeBridge.fetchDisplayInfo(),
      ]);
      if (inv) {
        setPeripherals(inv);
        if (inv.keyboardLayout) {
          setKbStandard(inv.keyboardLayout.layoutStandard);
          setKbSize(inv.keyboardLayout.suggestedSize);
          setLayoutAutoDetectedNote(
            `Detectado automaticamente: ${inv.keyboardLayout.languageLabel} · formato sugerido ${inv.keyboardLayout.suggestedSize}`
          );
        }
        if (inv.monitors.length > 0) setNativeMonitors(inv.monitors);
      }
      if (display?.available) {
        if (display.nativeRefreshRateHz) setNativeDisplayHz(display.nativeRefreshRateHz);
        if (display.monitorName) setNativeDisplayMonitor(display.monitorName);
        if (display.resolution) setNativeDisplayResolution(display.resolution);
        if (display.monitors && display.monitors.length > 0) setNativeMonitors(display.monitors);
      }
    } finally {
      setIsLoadingPeripherals(false);
    }
  };

  useEffect(() => {
    void loadConnectedPeripherals();
  }, []);

  // Build active layout keys & exact key count
  const mainRows = useMemo(() => buildMainBlockRows(kbStandard, kbSize), [kbStandard, kbSize]);
  const numpadRows = useMemo(() => buildNumpadRows(kbStandard), [kbStandard]);

  const activeLayoutCodes = useMemo(() => {
    const set = new Set<string>();
    mainRows.forEach((r) => r.forEach((k) => set.add(k.code)));
    if (kbSize === '100%' || kbSize === 'TKL') {
      NAV_TOP_ROW.forEach((k) => set.add(k.code));
      NAV_CLUSTER_ROWS.forEach((r) => r.forEach((k) => set.add(k.code)));
      ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].forEach((c) => set.add(c));
    }
    if (kbSize === '75%') {
      COMPACT_75_SIDE_COL.forEach((k) => set.add(k.code));
      ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].forEach((c) => set.add(c));
    }
    if (kbSize === '100%') {
      numpadRows.forEach((r) => r.forEach((k) => set.add(k.code)));
    }
    return set;
  }, [mainRows, numpadRows, kbSize]);

  const testedInLayoutCount = useMemo(() => {
    let count = 0;
    testedKeys.forEach((c) => {
      if (activeLayoutCodes.has(c)) count++;
    });
    return count;
  }, [testedKeys, activeLayoutCodes]);

  // Keyboard listener (normalizes NumpadComma -> NumpadDecimal as well)
  useEffect(() => {
    if (activeSubTab !== 'keyboard') return;

    const normalizeCode = (code: string) => (code === 'NumpadComma' ? 'NumpadDecimal' : code);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ContextMenu'].includes(e.code)) {
        e.preventDefault();
      }
      const code = normalizeCode(e.code);
      const locationLabel =
        e.location === 3
          ? 'Teclado Numérico (NumPad)'
          : e.location === 1
          ? 'Lado Esquerdo'
          : e.location === 2
          ? 'Lado Direito'
          : 'Bloco Principal';

      // If user presses a Numpad key while in a compact mode, automatically reveal Numpad!
      if (e.location === 3 && kbSize !== '100%') {
        setKbSize('100%');
      }

      setLastKeyInfo({ key: e.key === ' ' ? 'Space' : e.key, code, locationLabel });
      setPressedKeys((prev) => {
        const next = new Set(prev);
        next.add(code);
        setMaxSimultaneous((m) => Math.max(m, next.size));
        return next;
      });
      setTestedKeys((prev) => {
        const next = new Set(prev);
        next.add(code);
        return next;
      });
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const code = normalizeCode(e.code);
      setPressedKeys((prev) => {
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
    };

    const handleBlur = () => setPressedKeys(new Set());

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [activeSubTab, kbSize]);

  // Monitor RAF Hz estimator
  useEffect(() => {
    if (activeSubTab !== 'monitor') return;
    let rafId: number;
    let frames = 0;
    let startTime = performance.now();

    const tick = (now: number) => {
      frames++;
      setFrameSkipBoxPos((prev) => (prev + 1) % 8);
      if (now - startTime >= 1000) {
        const hz = Math.round((frames * 1000) / (now - startTime));
        setMeasuredRafHz(hz);
        frames = 0;
        startTime = now;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeSubTab]);

  // Mouse handlers
  const handleMouseMove = () => {
    const now = performance.now();
    moveTimestamps.current.push(now);
    const cutoff = now - 500;
    while (moveTimestamps.current.length > 0 && moveTimestamps.current[0] < cutoff) {
      moveTimestamps.current.shift();
    }
    const hz = Math.round(moveTimestamps.current.length * 2);
    setPollingRateHz(hz);
    setPeakPollingRateHz((peak) => Math.max(peak, hz));
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    if (e.button === 0) {
      const now = performance.now();
      const diff = now - lastLeftClickTime.current;
      if (lastLeftClickTime.current > 0 && diff < 65) {
        setDoubleClickWarning(`Duplo clique involuntário detectado (${diff.toFixed(1)} ms) — possível desgaste do switch.`);
      }
      lastLeftClickTime.current = now;
      setMouseClicks((prev) => ({ ...prev, left: prev.left + 1 }));
    } else if (e.button === 1) {
      setMouseClicks((prev) => ({ ...prev, middle: prev.middle + 1 }));
    } else if (e.button === 2) {
      setMouseClicks((prev) => ({ ...prev, right: prev.right + 1 }));
    } else if (e.button === 3) {
      setMouseClicks((prev) => ({ ...prev, back: prev.back + 1 }));
    } else if (e.button === 4) {
      setMouseClicks((prev) => ({ ...prev, forward: prev.forward + 1 }));
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.deltaY < 0) setWheelEvents((prev) => ({ ...prev, up: prev.up + 1 }));
    else if (e.deltaY > 0) setWheelEvents((prev) => ({ ...prev, down: prev.down + 1 }));
  };

  const renderKeyCap = (key: KeySpec, idx: number, compact = false) => {
    const isPressed = pressedKeys.has(key.code);
    const isTested = testedKeys.has(key.code);
    return (
      <div
        key={`${key.code}-${idx}`}
        style={{ flexGrow: key.w ?? 1, flexBasis: 0 }}
        className={`${compact ? 'h-9 text-[10px]' : 'h-10 text-[11px]'} min-w-[26px] px-1 rounded-md border flex items-center justify-center font-mono font-semibold select-none transition-all duration-75 ${
          isPressed
            ? 'bg-cyan-500 border-cyan-300 text-slate-950 scale-95 shadow-md shadow-cyan-500/40'
            : isTested
            ? 'bg-emerald-950/70 border-emerald-500/60 text-emerald-300'
            : 'bg-[#121623] border-slate-800 text-slate-400'
        }`}
        title={key.code}
      >
        {key.label}
      </div>
    );
  };

  const monitorTestColors = [
    { name: 'Preto', hex: '#000000' },
    { name: 'Branco', hex: '#FFFFFF' },
    { name: 'Vermelho', hex: '#FF0000' },
    { name: 'Verde', hex: '#00FF00' },
    { name: 'Azul', hex: '#0000FF' },
    { name: 'Ciano', hex: '#00FFFF' },
    { name: 'Amarelo', hex: '#FFFF00' },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Fullscreen Dead Pixel Color Overlay */}
      {activeMonitorColor && (
        <div
          onClick={() => setActiveMonitorColor(null)}
          style={{ backgroundColor: activeMonitorColor }}
          className="fixed inset-0 z-50 cursor-pointer flex items-end justify-center pb-8"
        >
          <div className="px-4 py-2 rounded-full bg-black/75 text-white text-xs font-mono border border-white/20">
            {t.peripherals.clickToExit}
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <Keyboard className="w-5 h-5 text-cyan-400" />
            {t.peripherals.title}
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Identificação real via USB VID/PID e softwares de periféricos + teste interativo completo de teclado (com NumPad e ABNT2), mouse e monitor.
          </p>
        </div>

        <button
          onClick={() => void loadConnectedPeripherals()}
          disabled={isLoadingPeripherals}
          className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPeripherals ? 'animate-spin' : ''}`} />
          <span>{isLoadingPeripherals ? 'Detectando...' : 'Reescanear Periféricos'}</span>
        </button>
      </div>

      {/* Identified Hardware Inventory */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-2">
          <div className="text-xs font-semibold text-slate-300 flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-cyan-400" />
            Teclados Conectados
          </div>
          {peripherals?.keyboards && peripherals.keyboards.length > 0 ? (
            <div className="space-y-1.5">
              {peripherals.keyboards.slice(0, 3).map((kb, idx) => (
                <div key={idx} className="text-xs">
                  <div className="font-semibold text-white truncate">{kb.name}</div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {kb.manufacturer} · {kb.details || kb.connectionType}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Abra no aplicativo Windows para identificar marca/modelo USB e layout do teclado.
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-2">
          <div className="text-xs font-semibold text-slate-300 flex items-center gap-2">
            <Mouse className="w-4 h-4 text-emerald-400" />
            Mouses Conectados
          </div>
          {peripherals?.mice && peripherals.mice.length > 0 ? (
            <div className="space-y-1.5">
              {peripherals.mice.slice(0, 3).map((m, idx) => (
                <div key={idx} className="text-xs">
                  <div className="font-semibold text-white truncate">{m.name}</div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {m.manufacturer} · {m.details || m.connectionType}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Abra no aplicativo Windows para identificar o modelo USB ou software do mouse conectado.
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-2">
          <div className="text-xs font-semibold text-slate-300 flex items-center gap-2">
            <Monitor className="w-4 h-4 text-purple-400" />
            Monitores ({nativeMonitors.length || (nativeDisplayMonitor ? 1 : 0)})
          </div>
          {nativeMonitors.length > 0 ? (
            <div className="space-y-1.5">
              {nativeMonitors.slice(0, 3).map((mon, idx) => (
                <div key={idx} className="text-xs">
                  <div className="font-semibold text-white truncate">
                    {mon.monitorModel} {mon.isPrimary ? '(Principal)' : ''}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {mon.resolution} · {mon.refreshRateHz > 0 ? `${mon.refreshRateHz} Hz` : 'Hz N/D'}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              {nativeDisplayMonitor || 'Conecte o agente Windows para ler EDID e taxa nativa em Hz.'}
            </p>
          )}
        </div>
      </div>

      {/* Detected Companion Peripheral Software (G HUB, Synapse, iCUE, etc.) */}
      {peripherals?.companionSoftware && peripherals.companionSoftware.length > 0 && (
        <div className="px-4 py-3 rounded-xl bg-[#0e111a] border border-slate-800/90 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-300 font-medium">
            <Cpu className="w-4 h-4 text-cyan-400" />
            <span>Softwares de periféricos detectados na máquina:</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {peripherals.companionSoftware.map((sw, idx) => (
              <span key={idx} className="text-slate-200 font-mono text-[11px]">
                {sw.name}{' '}
                <span className={sw.isRunning ? 'text-emerald-400' : 'text-slate-500'}>
                  ({sw.isRunning ? 'em execução' : 'instalado'})
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Sub-Tabs Navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800/80 pb-3">
        {[
          { id: 'keyboard' as const, label: t.peripherals.tabKeyboard, icon: Keyboard },
          { id: 'mouse' as const, label: t.peripherals.tabMouse, icon: Mouse },
          { id: 'monitor' as const, label: t.peripherals.tabMonitor, icon: Monitor },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveSubTab(tab.id)}
              className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors ${
                active
                  ? 'bg-cyan-600 text-white'
                  : 'bg-[#0e111a] border border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: KEYBOARD TESTER */}
      {activeSubTab === 'keyboard' && (
        <div className="space-y-4">
          {/* Layout & Size Selector Bar */}
          <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400 font-medium mr-1">Padrão:</span>
                {(['ABNT2', 'ANSI'] as KeyboardStandard[]).map((std) => (
                  <button
                    key={std}
                    onClick={() => setKbStandard(std)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                      kbStandard === std
                        ? 'bg-cyan-600 text-white'
                        : 'bg-[#090b12] border border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {std === 'ABNT2' ? 'ABNT2 (BR / Ç)' : 'ANSI (US)'}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400 font-medium mr-1">Formato:</span>
                {(
                  [
                    { id: '100%', label: '100% (com NumPad)' },
                    { id: 'TKL', label: 'TKL (80%)' },
                    { id: '75%', label: '75%' },
                    { id: '60%', label: '60%' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    onClick={() => setKbSize(item.id)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                      kbSize === item.id
                        ? 'bg-cyan-600 text-white'
                        : 'bg-[#090b12] border border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              onClick={() => {
                setTestedKeys(new Set());
                setPressedKeys(new Set());
                setMaxSimultaneous(0);
                setLastKeyInfo(null);
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Limpar Teste</span>
            </button>
          </div>

          {layoutAutoDetectedNote && (
            <div className="text-[11px] text-slate-400 px-1">{layoutAutoDetectedNote}</div>
          )}

          {/* Live Key Stats Row */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-[#0e111a] border border-slate-800/90">
              <div className="text-[11px] text-slate-400">Última Tecla Pressionada</div>
              <div className="text-base font-bold font-mono text-white mt-0.5 truncate">
                {lastKeyInfo ? `${lastKeyInfo.key} (${lastKeyInfo.code})` : 'Pressione qualquer tecla'}
              </div>
              <div className="text-[11px] text-cyan-400 mt-0.5">
                {lastKeyInfo ? lastKeyInfo.locationLabel : 'Suporta NumPad e ABNT2'}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#0e111a] border border-slate-800/90">
              <div className="text-[11px] text-slate-400">Teclas Testadas no Layout ({kbSize})</div>
              <div className="text-base font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
                {testedInLayoutCount} / {activeLayoutCodes.size}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {Math.round((testedInLayoutCount / Math.max(1, activeLayoutCodes.size)) * 100)}% concluído
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#0e111a] border border-slate-800/90">
              <div className="text-[11px] text-slate-400">Rollover (Anti-Ghosting)</div>
              <div className="text-base font-bold font-mono tabular-nums text-cyan-400 mt-0.5">
                {pressedKeys.size} ativas · Máx {maxSimultaneous} simultâneas
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Segure várias teclas juntas para testar N-Key Rollover
              </div>
            </div>
          </div>

          {/* Complete Interactive Keyboard Diagram */}
          <div className="p-4 rounded-xl bg-[#0a0c13] border border-slate-800/90 overflow-x-auto">
            <div className="min-w-[780px] flex gap-3 items-start">
              {/* Main Alphanumeric Block */}
              <div className="flex-1 space-y-1.5">
                {mainRows.map((row, rIdx) => (
                  <div key={rIdx} className="flex gap-1.5">
                    {row.map((key, kIdx) => renderKeyCap(key, kIdx))}
                  </div>
                ))}
              </div>

              {/* Compact 75% Right Column + Arrows */}
              {kbSize === '75%' && (
                <div className="w-[155px] shrink-0 space-y-1.5">
                  <div className="space-y-1.5">
                    {COMPACT_75_SIDE_COL.slice(0, 4).map((k, idx) => (
                      <div key={k.code} className="flex gap-1.5">
                        {renderKeyCap(k, idx)}
                      </div>
                    ))}
                  </div>
                  <div className="pt-1 space-y-1.5">
                    <div className="flex justify-center gap-1.5">
                      <div className="flex-1" />
                      {renderKeyCap({ code: 'ArrowUp', label: '↑' }, 0, true)}
                      <div className="flex-1" />
                    </div>
                    <div className="flex gap-1.5">
                      {renderKeyCap({ code: 'ArrowLeft', label: '←' }, 0, true)}
                      {renderKeyCap({ code: 'ArrowDown', label: '↓' }, 1, true)}
                      {renderKeyCap({ code: 'ArrowRight', label: '→' }, 2, true)}
                    </div>
                  </div>
                </div>
              )}

              {/* Navigation Cluster + Arrows (TKL & 100%) */}
              {(kbSize === 'TKL' || kbSize === '100%') && (
                <div className="w-[150px] shrink-0 flex flex-col justify-between self-stretch space-y-1.5">
                  <div className="flex gap-1.5">
                    {NAV_TOP_ROW.map((k, idx) => renderKeyCap(k, idx, true))}
                  </div>
                  <div className="space-y-1.5">
                    {NAV_CLUSTER_ROWS.map((row, rIdx) => (
                      <div key={rIdx} className="flex gap-1.5">
                        {row.map((k, kIdx) => renderKeyCap(k, kIdx, true))}
                      </div>
                    ))}
                  </div>
                  <div className="space-y-1.5 pt-6">
                    <div className="flex gap-1.5">
                      <div className="flex-1" />
                      {renderKeyCap({ code: 'ArrowUp', label: '↑' }, 0, true)}
                      <div className="flex-1" />
                    </div>
                    <div className="flex gap-1.5">
                      {renderKeyCap({ code: 'ArrowLeft', label: '←' }, 0, true)}
                      {renderKeyCap({ code: 'ArrowDown', label: '↓' }, 1, true)}
                      {renderKeyCap({ code: 'ArrowRight', label: '→' }, 2, true)}
                    </div>
                  </div>
                </div>
              )}

              {/* Full Numpad Cluster (100% Full-Size) */}
              {kbSize === '100%' && (
                <div className="w-[190px] shrink-0 space-y-1.5 pt-[46px]">
                  {numpadRows.map((row, rIdx) => (
                    <div key={rIdx} className="flex gap-1.5">
                      {row.map((k, kIdx) => renderKeyCap(k, kIdx, true))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: MOUSE TESTER */}
      {activeSubTab === 'mouse' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div
              onMouseMove={handleMouseMove}
              onMouseDown={handleMouseDown}
              onWheel={handleWheel}
              onContextMenu={(e) => e.preventDefault()}
              className="h-64 rounded-xl bg-[#0a0c13] border border-slate-800 hover:border-cyan-500/50 flex flex-col items-center justify-center text-center p-6 select-none cursor-crosshair transition-colors"
            >
              <Mouse className="w-8 h-8 text-cyan-400 mb-3" />
              <div className="text-sm font-semibold text-white">
                Mova o mouse em círculos e clique dentro desta área
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Mede taxa de atualização (Polling Rate Hz), botões laterais, scroll e desgaste de duplo clique.
              </p>
              <div className="mt-4 flex items-center gap-6 font-mono tabular-nums">
                <div>
                  <span className="text-[10px] text-slate-500 block">Polling Atual</span>
                  <span className="text-xl font-bold text-cyan-400">{pollingRateHz} Hz</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">Pico Medido</span>
                  <span className="text-xl font-bold text-emerald-400">{peakPollingRateHz} Hz</span>
                </div>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Contadores de Botões e Scroll</h3>
                <button
                  onClick={() => {
                    setMouseClicks({ left: 0, middle: 0, right: 0, back: 0, forward: 0 });
                    setWheelEvents({ up: 0, down: 0 });
                    setPeakPollingRateHz(0);
                    setDoubleClickWarning(null);
                  }}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  Zerar
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Esquerdo</span>
                  <span className="text-lg font-bold text-white">{mouseClicks.left}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Direito</span>
                  <span className="text-lg font-bold text-white">{mouseClicks.right}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Meio (Scroll)</span>
                  <span className="text-lg font-bold text-white">{mouseClicks.middle}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Lateral Voltar</span>
                  <span className="text-lg font-bold text-white">{mouseClicks.back}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Lateral Avançar</span>
                  <span className="text-lg font-bold text-white">{mouseClicks.forward}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#090b12] border border-slate-800">
                  <span className="text-slate-500 block">Scroll ↑ / ↓</span>
                  <span className="text-lg font-bold text-cyan-400">
                    {wheelEvents.up} / {wheelEvents.down}
                  </span>
                </div>
              </div>

              {doubleClickWarning && (
                <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{doubleClickWarning}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MONITOR TESTER */}
      {activeSubTab === 'monitor' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-2">
              <div className="text-xs font-semibold text-white">Taxa de Atualização Medida</div>
              <div className="flex items-baseline gap-4 font-mono tabular-nums">
                <div>
                  <span className="text-2xl font-bold text-cyan-400">
                    {nativeDisplayHz ? `${nativeDisplayHz} Hz` : `${measuredRafHz || '--'} Hz`}
                  </span>
                  <span className="text-[11px] text-slate-400 ml-2">
                    {nativeDisplayHz ? 'Nativo Windows' : 'Estimativa navegador (RAF)'}
                  </span>
                </div>
              </div>
              {nativeDisplayResolution && (
                <div className="text-xs text-slate-400 font-mono">
                  {nativeDisplayMonitor} · {nativeDisplayResolution}
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-2">
              <div className="text-xs font-semibold text-white">Teste Visual de Frame Skipping</div>
              <div className="grid grid-cols-8 gap-1.5 pt-1">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={i}
                    className={`h-8 rounded transition-none ${
                      frameSkipBoxPos === i ? 'bg-cyan-400' : 'bg-slate-900 border border-slate-800'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#0e111a] border border-slate-800/90 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Teste de Dead Pixel / Stuck Pixel</h3>
                <p className="text-xs text-slate-400">
                  Clique em uma cor para preencher toda a tela e inspecionar pontos defeituosos.
                </p>
              </div>
              <Maximize2 className="w-4 h-4 text-slate-500" />
            </div>

            <div className="flex flex-wrap gap-2">
              {monitorTestColors.map((c) => (
                <button
                  key={c.hex}
                  onClick={() => setActiveMonitorColor(c.hex)}
                  className="px-3 py-2 rounded-lg bg-[#090b12] border border-slate-800 hover:border-slate-600 text-xs text-slate-200 flex items-center gap-2 cursor-pointer"
                >
                  <span
                    className="w-3.5 h-3.5 rounded-sm border border-slate-600"
                    style={{ backgroundColor: c.hex }}
                  />
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
