param(
    [ValidateSet('All', 'Portable', 'Installer')]
    [string]$Target = 'All',
    [switch]$InstallInnoIfMissing
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

Write-Host '=== PC CONTROL ULTIMATE v2.5.0 - Build Release x64 (.NET 10) ===' -ForegroundColor Magenta

$DistIndex = Join-Path $RepoRoot 'dist\index.html'
if (-not (Test-Path $DistIndex)) {
    Write-Host '[UI] Pasta dist\index.html nao encontrada. Compilando interface React...' -ForegroundColor Yellow
    if (Get-Command bun -ErrorAction SilentlyContinue) {
        & bun install --frozen-lockfile
        & bun run build
    } elseif (Get-Command npm -ErrorAction SilentlyContinue) {
        & npm install --no-audit --no-fund
        & npm run build
    } else {
        throw 'dist\index.html nao encontrado e nem Bun nem Node/npm estao instalados.'
    }
}

$PublishDir = Join-Path $RepoRoot 'publish\win-x64'
if (Test-Path $PublishDir) {
    Remove-Item -Path $PublishDir -Recurse -Force
}

& dotnet restore PCControlUltimate.sln
& dotnet publish src/PCControlUltimate.App/PCControlUltimate.App.csproj `
    -c Release `
    -r win-x64 `
    --self-contained true `
    -p:PublishSingleFile=false `
    -p:DebugType=none `
    -p:DebugSymbols=false `
    -o $PublishDir

if ($LASTEXITCODE -ne 0) {
    throw "Falha no dotnet publish (codigo $LASTEXITCODE)."
}

Write-Host "[OK] Executavel base compilado em: $PublishDir\PCControlUltimate.App.exe" -ForegroundColor Green

function Find-InnoSetupCompiler {
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    return $null
}

if ($Target -eq 'All' -or $Target -eq 'Portable') {
    Write-Host '=== Gerando Versao Portatil (Sem Instalacao) ===' -ForegroundColor Cyan
    $PortableRoot = Join-Path $RepoRoot 'publish\PCControlUltimate-Portable-x64'
    $PortableZip = Join-Path $RepoRoot 'publish\PCControlUltimate-Portable-win-x64-v2.5.zip'

    if (Test-Path $PortableRoot) { Remove-Item -Path $PortableRoot -Recurse -Force }
    if (Test-Path $PortableZip) { Remove-Item -Path $PortableZip -Force }

    New-Item -ItemType Directory -Path $PortableRoot -Force | Out-Null
    Copy-Item -Path (Join-Path $PublishDir '*') -Destination $PortableRoot -Recurse -Force

    Set-Content -Path (Join-Path $PortableRoot 'portable.mode') -Value 'PC Control Ultimate Portable Mode Enabled - Dados, Logs e WebView2 salvos em PortableData\' -Encoding UTF8
    Set-Content -Path (Join-Path $PortableRoot 'LEIA_ME_PORTATIL.txt') -Value @"
============================================================================
  PC CONTROL ULTIMATE v2.5.0 - VERSAO PORTATIL (SEM INSTALACAO)
  feito por Paulo_PK
============================================================================

1. Nao precisa instalar! Basta extrair esta pasta em qualquer local ou pendrive.
2. De duplo clique em: PCControlUltimate.App.exe
3. O arquivo "portable.mode" garante que o banco de dados, logs e cache do
   WebView2 fiquem salvos dentro da subpasta "PortableData\", sem deixar
   arquivos espalhados no Windows.
4. Ao abrir, clique em "Sim" no aviso de Administrador (UAC) para liberar
   todos os sensores de temperatura de CPU, GPU e discos.
============================================================================
"@ -Encoding UTF8

    Compress-Archive -Path (Join-Path $PortableRoot '*') -DestinationPath $PortableZip -Force
    Write-Host "[OK] Versao Portatil pronta em: $PortableZip" -ForegroundColor Green
}

if ($Target -eq 'All' -or $Target -eq 'Installer') {
    Write-Host '=== Gerando Instalador Padrao Windows (.EXE - Inno Setup) ===' -ForegroundColor Cyan
    $Iscc = Find-InnoSetupCompiler

    if (-not $Iscc -and $InstallInnoIfMissing) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
        if ($winget) {
            Write-Host 'Inno Setup 6 nao encontrado. Instalando via winget...' -ForegroundColor Yellow
            & winget install --id JRSoftware.InnoSetup -e --source winget --accept-source-agreements --accept-package-agreements
            $Iscc = Find-InnoSetupCompiler
        }
    }

    if ($Iscc) {
        $IssPath = Join-Path $RepoRoot 'installer\PCControlUltimate-Setup.iss'
        $InstallerOutDir = Join-Path $RepoRoot 'publish\installer'
        New-Item -ItemType Directory -Path $InstallerOutDir -Force | Out-Null

        & $Iscc "/DSourceDir=$PublishDir" "/DOutputDir=$InstallerOutDir" $IssPath
        if ($LASTEXITCODE -ne 0) {
            throw "Inno Setup (ISCC.exe) falhou com codigo $LASTEXITCODE."
        }
        Write-Host "[OK] Instalador Windows gerado em: $InstallerOutDir\PCControlUltimate_Setup_x64_v2.5.exe" -ForegroundColor Green
    } else {
        Write-Host '[AVISO] Inno Setup 6 (ISCC.exe) nao encontrado. Instale o Inno Setup 6 (ou rode com -InstallInnoIfMissing) para gerar o Setup .EXE.' -ForegroundColor Yellow
    }
}
