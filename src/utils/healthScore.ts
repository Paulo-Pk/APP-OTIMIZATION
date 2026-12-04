import { HardwareTelemetry } from '../types';

export type PillarStatus = 'Saudável' | 'Atenção' | 'Crítico' | 'Não verificado';

export interface HealthPillarResult {
  id: 'cpu_temp' | 'gpu_temp' | 'ram' | 'storage' | 'cpu_load';
  label: string;
  points: number;
  maxPoints: number;
  measured: boolean;
  status: PillarStatus;
  measuredValue: string;
  reason: string;
}

export interface RealHealthReport {
  score: number;
  measuredPillars: number;
  totalPillars: number;
  coveragePercent: number;
  gradeLabel: 'Excelente' | 'Bom' | 'Atenção' | 'Crítico' | 'Aguardando sensores';
  pillars: HealthPillarResult[];
  detectedIssues: Array<{
    id: string;
    component: string;
    severity: 'Atenção' | 'Crítico';
    title: string;
    evidence: string;
    recommendation: string;
    tweakIdRef?: string;
  }>;
}

export function computeRealHealthReport(telemetry?: HardwareTelemetry | null): RealHealthReport {
  if (!telemetry) {
    return {
      score: 0,
      measuredPillars: 0,
      totalPillars: 5,
      coveragePercent: 0,
      gradeLabel: 'Aguardando sensores',
      pillars: [],
      detectedIssues: [],
    };
  }

  const pillars: HealthPillarResult[] = [];
  const detectedIssues: RealHealthReport['detectedIssues'] = [];

  // 1. CPU Thermal Pillar (25 pts)
  const cpuTempOk = Boolean(telemetry.cpu.temperatureAvailable && telemetry.cpu.temperature > 0);
  if (cpuTempOk) {
    const t = telemetry.cpu.temperature;
    let pts = 25;
    let status: PillarStatus = 'Saudável';
    let reason = 'Temperatura dentro da faixa ideal de operação.';
    if (t >= 85) {
      pts = 5;
      status = 'Crítico';
      reason = 'Temperatura muito alta — risco imediato de thermal throttling.';
      detectedIssues.push({
        id: 'real-cpu-hot',
        component: 'CPU · Térmica',
        severity: 'Crítico',
        title: `Temperatura crítica na CPU (${t.toFixed(1)}°C)`,
        evidence: `Sensor físico reportou ${t.toFixed(1)}°C no pacote da CPU.`,
        recommendation: 'Verifique pasta térmica, curva de ventoinha/watercooler e fluxo de ar do gabinete.',
      });
    } else if (t >= 76) {
      pts = 14;
      status = 'Atenção';
      reason = 'Temperatura elevada; considere revisar curva de ventoinhas.';
      detectedIssues.push({
        id: 'real-cpu-warm',
        component: 'CPU · Térmica',
        severity: 'Atenção',
        title: `Temperatura elevada na CPU (${t.toFixed(1)}°C)`,
        evidence: `Leitura atual em ${t.toFixed(1)}°C.`,
        recommendation: 'Monitore durante jogos pesados e verifique ventilação do gabinete.',
      });
    } else if (t >= 66) {
      pts = 21;
      status = 'Saudável';
      reason = 'Temperatura normal para carga moderada/alta.';
    }
    pillars.push({
      id: 'cpu_temp',
      label: 'Térmica CPU',
      points: pts,
      maxPoints: 25,
      measured: true,
      status,
      measuredValue: `${t.toFixed(1)}°C`,
      reason,
    });
  } else {
    pillars.push({
      id: 'cpu_temp',
      label: 'Térmica CPU',
      points: 12,
      maxPoints: 25,
      measured: false,
      status: 'Não verificado',
      measuredValue: 'Indisponível',
      reason:
        telemetry.cpu.pawnIoDriverInstalled === false
          ? 'Driver térmico PawnIO não instalado — temperatura da CPU não pôde ser verificada.'
          : 'Sensor térmico da CPU não reportado nesta sessão (execute como Administrador).',
    });
    detectedIssues.push({
      id: 'real-cpu-sensor-missing',
      component: 'CPU · Sensores',
      severity: 'Atenção',
      title: 'Temperatura da CPU não está sendo medida',
      evidence:
        telemetry.cpu.pawnIoDriverInstalled === false
          ? 'O driver kernel PawnIO não está instalado no Windows.'
          : 'Nenhum sensor térmico da CPU retornou leitura válida.',
      recommendation: 'Instale o driver PawnIO na tela Inicial ou Monitor de Hardware e execute como Administrador.',
    });
  }

  // 2. GPU Thermal Pillar (20 pts)
  const gpuTempOk = Boolean(telemetry.gpu.temperatureAvailable && telemetry.gpu.temperature > 0);
  if (gpuTempOk) {
    const t = telemetry.gpu.temperature;
    let pts = 20;
    let status: PillarStatus = 'Saudável';
    let reason = 'Temperatura da placa de vídeo dentro da faixa segura.';
    if (t >= 86) {
      pts = 3;
      status = 'Crítico';
      reason = 'GPU próxima ao limite térmico — possível queda de clock.';
      detectedIssues.push({
        id: 'real-gpu-hot',
        component: 'GPU · Térmica',
        severity: 'Crítico',
        title: `Superaquecimento na GPU (${t.toFixed(1)}°C)`,
        evidence: `Sensor da GPU marcou ${t.toFixed(1)}°C.`,
        recommendation: 'Aumente a curva de fan da GPU, limpe poeira dos dissipadores e verifique ventilação.',
      });
    } else if (t >= 79) {
      pts = 10;
      status = 'Atenção';
      reason = 'GPU operando quente; vale acompanhar o hotspot.';
    } else if (t >= 69) {
      pts = 16;
      status = 'Saudável';
      reason = 'Temperatura típica em jogos ou renderização.';
    }
    pillars.push({
      id: 'gpu_temp',
      label: 'Térmica GPU',
      points: pts,
      maxPoints: 20,
      measured: true,
      status,
      measuredValue: `${t.toFixed(1)}°C`,
      reason,
    });
  } else {
    pillars.push({
      id: 'gpu_temp',
      label: 'Térmica GPU',
      points: 12,
      maxPoints: 20,
      measured: false,
      status: 'Não verificado',
      measuredValue: 'Indisponível',
      reason: 'Sensor térmico da GPU não detectado neste ambiente.',
    });
  }

  // 3. RAM Pressure Pillar (20 pts)
  const ramOk = telemetry.ram.totalGB > 0;
  if (ramOk) {
    const pct = telemetry.ram.percentage;
    let pts = 20;
    let status: PillarStatus = 'Saudável';
    let reason = 'Memória RAM com folga confortável.';
    if (pct > 85) {
      pts = 4;
      status = 'Crítico';
      reason = 'RAM quase saturada — alto risco de travamentos e paginação em disco.';
      detectedIssues.push({
        id: 'real-ram-high',
        component: 'Memória RAM',
        severity: 'Crítico',
        title: `Uso crítico de RAM (${pct.toFixed(0)}%)`,
        evidence: `${telemetry.ram.usedGB.toFixed(1)} GB em uso de ${telemetry.ram.totalGB.toFixed(1)} GB totais.`,
        recommendation: 'Feche aplicativos pesados em segundo plano ou limpe a memória em espera (Standby List).',
        tweakIdRef: 'mem-standby-clean',
      });
    } else if (pct >= 75) {
      pts = 10;
      status = 'Atenção';
      reason = 'Pressão elevada de memória — aplicativos em segundo plano consomem bastante RAM.';
      detectedIssues.push({
        id: 'real-ram-moderate',
        component: 'Memória RAM',
        severity: 'Atenção',
        title: `Pressão elevada na RAM (${pct.toFixed(0)}%)`,
        evidence: `${telemetry.ram.usedGB.toFixed(1)}/${telemetry.ram.totalGB.toFixed(1)} GB ocupados.`,
        recommendation: 'Revise aplicativos na Inicialização ou limpe o cache em espera.',
        tweakIdRef: 'mem-standby-clean',
      });
    } else if (pct >= 60) {
      pts = 16;
      status = 'Saudável';
      reason = 'Uso moderado de memória RAM.';
    }
    pillars.push({
      id: 'ram',
      label: 'Memória RAM',
      points: pts,
      maxPoints: 20,
      measured: true,
      status,
      measuredValue: `${pct.toFixed(0)}% (${telemetry.ram.usedGB.toFixed(1)}/${telemetry.ram.totalGB.toFixed(0)} GB)`,
      reason,
    });
  } else {
    pillars.push({
      id: 'ram',
      label: 'Memória RAM',
      points: 0,
      maxPoints: 20,
      measured: false,
      status: 'Não verificado',
      measuredValue: 'Indisponível',
      reason: 'Aguardando leitura real de memória do agente Windows.',
    });
  }

  // 4. Storage & SMART Pillar (20 pts)
  const sysDisk =
    telemetry.disks.find((d) => d.isSystemDisk && d.capacityGB > 0) ??
    telemetry.disks.find((d) => d.capacityGB > 0);
  if (sysDisk && sysDisk.capacityGB > 0) {
    const freePct = (sysDisk.freeSpaceGB / sysDisk.capacityGB) * 100;
    let pts = 20;
    let status: PillarStatus = 'Saudável';
    let reason = `${sysDisk.freeSpaceGB.toFixed(0)} GB livres (${freePct.toFixed(0)}%) na unidade principal.`;

    if (freePct < 8) {
      pts = 3;
      status = 'Crítico';
      reason = `Espaço crítico no disco do sistema (apenas ${freePct.toFixed(0)}% livre).`;
      detectedIssues.push({
        id: 'real-disk-critical',
        component: 'Armazenamento',
        severity: 'Crítico',
        title: `Disco do sistema quase cheio (${sysDisk.freeSpaceGB.toFixed(1)} GB livres)`,
        evidence: `Apenas ${freePct.toFixed(1)}% livres em ${sysDisk.model || 'Disco Principal'} (${sysDisk.capacityGB.toFixed(0)} GB).`,
        recommendation: 'Abra a aba Limpeza & Otimização para remover caches temporários e arquivos grandes.',
      });
    } else if (freePct < 15) {
      pts = 9;
      status = 'Atenção';
      reason = `Pouco espaço livre (${freePct.toFixed(0)}%) — SSDs perdem desempenho abaixo de 15% livre.`;
      detectedIssues.push({
        id: 'real-disk-low',
        component: 'Armazenamento',
        severity: 'Atenção',
        title: `Espaço livre reduzido no disco principal (${freePct.toFixed(0)}%)`,
        evidence: `${sysDisk.freeSpaceGB.toFixed(1)} GB livres de ${sysDisk.capacityGB.toFixed(0)} GB.`,
        recommendation: 'Execute uma limpeza de caches temporários para recuperar folga de escrita.',
      });
    } else if (freePct < 25) {
      pts = 15;
      status = 'Saudável';
    }

    if (sysDisk.healthPercent > 0 && sysDisk.healthPercent < 85) {
      pts = Math.max(0, pts - 6);
      status = sysDisk.healthPercent < 70 ? 'Crítico' : 'Atenção';
      reason += ` Vida útil S.M.A.R.T. em ${sysDisk.healthPercent}%.`;
    }
    if (sysDisk.temperature >= 55) {
      pts = Math.max(0, pts - 4);
      if (status === 'Saudável') status = 'Atenção';
      reason += ` Disco aquecido (${sysDisk.temperature}°C).`;
    }

    pillars.push({
      id: 'storage',
      label: 'Armazenamento',
      points: pts,
      maxPoints: 20,
      measured: true,
      status,
      measuredValue: `${sysDisk.freeSpaceGB.toFixed(0)} GB livres (${freePct.toFixed(0)}%)`,
      reason,
    });
  } else {
    pillars.push({
      id: 'storage',
      label: 'Armazenamento',
      points: 0,
      maxPoints: 20,
      measured: false,
      status: 'Não verificado',
      measuredValue: 'Indisponível',
      reason: 'Aguardando leitura de volumes do agente Windows.',
    });
  }

  // 5. CPU Load Pillar (15 pts)
  const cpuLoadOk = telemetry.cpu.cores > 0 || telemetry.cpu.load > 0;
  if (cpuLoadOk) {
    const load = telemetry.cpu.load;
    let pts = 15;
    let status: PillarStatus = 'Saudável';
    let reason = 'Processador com boa folga de processamento.';
    if (load >= 92) {
      pts = 3;
      status = 'Crítico';
      reason = 'CPU em saturação máxima — processos podem estar competindo por tempo de núcleo.';
    } else if (load >= 80) {
      pts = 7;
      status = 'Atenção';
      reason = 'Carga elevada de CPU no momento.';
    } else if (load >= 60) {
      pts = 12;
      status = 'Saudável';
      reason = 'Carga moderada de CPU.';
    }
    pillars.push({
      id: 'cpu_load',
      label: 'Carga da CPU',
      points: pts,
      maxPoints: 15,
      measured: true,
      status,
      measuredValue: `${load.toFixed(0)}%`,
      reason,
    });
  } else {
    pillars.push({
      id: 'cpu_load',
      label: 'Carga da CPU',
      points: 0,
      maxPoints: 15,
      measured: false,
      status: 'Não verificado',
      measuredValue: 'Indisponível',
      reason: 'Aguardando leitura de carga do processador.',
    });
  }

  const measuredPillars = pillars.filter((p) => p.measured).length;
  const totalPillars = pillars.length;
  const coveragePercent = Math.round((measuredPillars / totalPillars) * 100);
  const rawTotal = pillars.reduce((sum, p) => sum + p.points, 0);
  const score = measuredPillars > 0 ? Math.max(0, Math.min(100, Math.round(rawTotal))) : 0;

  let gradeLabel: RealHealthReport['gradeLabel'] = 'Aguardando sensores';
  if (measuredPillars > 0) {
    if (score >= 88) gradeLabel = 'Excelente';
    else if (score >= 72) gradeLabel = 'Bom';
    else if (score >= 52) gradeLabel = 'Atenção';
    else gradeLabel = 'Crítico';
  }

  return {
    score,
    measuredPillars,
    totalPillars,
    coveragePercent,
    gradeLabel,
    pillars,
    detectedIssues,
  };
}
