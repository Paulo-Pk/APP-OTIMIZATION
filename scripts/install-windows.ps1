param(
    [ValidateSet('Interactive', 'Installer', 'Portable', 'Direct')]
    [string]$Mode = 'Interactive'
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

if ($Mode -eq 'Interactive') {
    Write-Host ''
    Write-Host 'Escolha como deseja preparar o PC Control Ultimate no Windows:' -ForegroundColor Cyan
    Write-Host '  [1] Instalador Padrao Windows (.EXE Setup - Assistente Avancar -> Instalar)' -ForegroundColor White
    Write-Host '  [2] Versao Portatil (Sem instalar - gera pasta pronta + ZIP com portable.mode)' -ForegroundColor White
    Write-Host '  [3] Instalacao Direta Rapida (instala direto no perfil atual sem assistente)' -ForegroundColor White
    Write-Host ''
    $choice = Read-Host 'Digite 1, 2 ou 3 [Padrao: 1]'
    switch ($choice.Trim()) {
        '2' { $Mode = 'Portable' }
        '3' { $Mode = 'Direct' }
        default { $Mode = 'Installer' }
    }
}

Write-Host "[1/5] Verificando estrutura do pacote PC Control Ultimate (Modo: $Mode)..." -ForegroundColor Cyan
$AppProject = Join-Path $RepoRoot 'src\PCControlUltimate.App\PCControlUltimate.App.csproj'
$DistIndex = Join-Path $RepoRoot 'dist\index.html'

if (-not (Test-Path $AppProject)) {
    throw "Arquivo do projeto nao encontrado: $AppProject. Extraia TODO o conteudo do arquivo ZIP antes de executar."
}

if (-not (Test-Path $DistIndex)) {
    Write-Host 'Aviso: Pasta dist\index.html nao encontrada. Tentando gerar frontend com bun/npm...' -ForegroundColor Yellow
    if (Get-Command bun -ErrorAction SilentlyContinue) {
        & bun install --frozen-lockfile
        & bun run build
    } elseif (Get-Command npm -ErrorAction SilentlyContinue) {
        & npm install --no-audit --no-fund
        & npm run build
    } else {
        throw 'A pasta dist\index.html nao esta presente e nem Bun nem Node.js/npm foram encontrados. Baixe o pacote completo novamente.'
    }
}

function Test-DotNet10Sdk {
    $dotnetCmd = Get-Command dotnet -ErrorAction SilentlyContinue
    if (-not $dotnetCmd) {
        $defaultPath = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'
        if (Test-Path $defaultPath) {
            $env:Path = "$(Join-Path $env:ProgramFiles 'dotnet');$env:Path"
        } else {
            return $false
        }
    }
    try {
        $sdks = & dotnet --list-sdks 2>$null
        return [bool]($sdks | Where-Object { $_ -match '^10\.' })
    } catch {
        return $false
    }
}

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

Write-Host '[2/5] Verificando .NET 10 SDK...' -ForegroundColor Cyan
if (-not (Test-DotNet10Sdk)) {
    Write-Host '.NET 10 SDK nao encontrado. Tentando instalar automaticamente via winget...' -ForegroundColor Yellow
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        & winget install --id Microsoft.DotNet.SDK.10 -e --source winget --accept-source-agreements --accept-package-agreements
        $env:Path = [System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User')
    }

    if (-not (Test-DotNet10Sdk)) {
        Write-Host ''
        Write-Host 'Nao foi possivel detectar o .NET 10 SDK automaticamente.' -ForegroundColor Red
        Write-Host 'Instale o .NET 10 SDK (x64) em: https://dotnet.microsoft.com/download/dotnet/10.0' -ForegroundColor Yellow
        Write-Host 'Depois feche e abra novamente o arquivo .bat.' -ForegroundColor Yellow
        Start-Process 'https://dotnet.microsoft.com/download/dotnet/10.0'
        exit 1
    }
}
Write-Host '  -> .NET 10 SDK confirmado!' -ForegroundColor Green

Write-Host '[3/5] Compilando PC Control Ultimate (Release | win-x64)...' -ForegroundColor Cyan
$PublishDir = Join-Path $RepoRoot 'publish\win-x64'
if (Test-Path $PublishDir) {
    Remove-Item -Path $PublishDir -Recurse -Force
}

& dotnet publish $AppProject `
    -c Release `
    -r win-x64 `
    --self-contained true `
    -p:PublishSingleFile=false `
    -p:DebugType=none `
    -p:DebugSymbols=false `
    -o $PublishDir

if ($LASTEXITCODE -ne 0) {
    throw "Falha ao compilar o PC Control Ultimate (dotnet publish retornou codigo $LASTEXITCODE)."
}

$PublishedExe = Join-Path $PublishDir 'PCControlUltimate.App.exe'
if (-not (Test-Path $PublishedExe)) {
    throw "Executavel nao gerado em $PublishedExe."
}

if ($Mode -eq 'Portable') {
    Write-Host '[4/5] Montando pasta Portatil (sem instalacao no Windows)...' -ForegroundColor Cyan
    $PortableDir = Join-Path $RepoRoot 'PCControlUltimate-Portable-x64'
    $PortableZip = Join-Path $RepoRoot 'PCControlUltimate-Portable-win-x64-v2.5.zip'

    Get-Process -Name 'PCControlUltimate.App' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300

    if (Test-Path $PortableDir) { Remove-Item -Path $PortableDir -Recurse -Force }
    if (Test-Path $PortableZip) { Remove-Item -Path $PortableZip -Force }

    New-Item -ItemType Directory -Path $PortableDir -Force | Out-Null
    Copy-Item -Path (Join-Path $PublishDir '*') -Destination $PortableDir -Recurse -Force

    Set-Content -Path (Join-Path $PortableDir 'portable.mode') -Value 'PC Control Ultimate Portable Mode Enabled' -Encoding UTF8
    Set-Content -Path (Join-Path $PortableDir 'LEIA_ME_PORTATIL.txt') -Value @"
PC CONTROL ULTIMATE v2.5.0 - VERSAO PORTATIL (feito por Paulo_PK)
- Nao precisa instalar: basta executar PCControlUltimate.App.exe.
- Todos os dados (SQLite, Logs e cache WebView2) ficam na subpasta PortableData\.
- Pode ser copiado para pendrive ou qualquer pasta do computador.
"@ -Encoding UTF8

    Compress-Archive -Path (Join-Path $PortableDir '*') -DestinationPath $PortableZip -Force
    Write-Host "  -> Pasta portatil pronta: $PortableDir" -ForegroundColor Green
    Write-Host "  -> ZIP portatil pronto:   $PortableZip" -ForegroundColor Green

    Write-Host '[5/5] Abrindo PC Control Ultimate em Modo Portatil...' -ForegroundColor Cyan
    Start-Process -FilePath (Join-Path $PortableDir 'PCControlUltimate.App.exe') -WorkingDirectory $PortableDir
    Write-Host '  -> Aplicativo portatil iniciado com sucesso!' -ForegroundColor Green
    exit 0
}

if ($Mode -eq 'Installer') {
    Write-Host '[4/5] Compilando Instalador Padrao Windows (.EXE - Inno Setup)...' -ForegroundColor Cyan
    $Iscc = Find-InnoSetupCompiler
    if (-not $Iscc) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
        if ($winget) {
            Write-Host '  -> Instalando Inno Setup 6 via winget para gerar o Setup .EXE...' -ForegroundColor Yellow
            & winget install --id JRSoftware.InnoSetup -e --source winget --accept-source-agreements --accept-package-agreements
            $Iscc = Find-InnoSetupCompiler
        }
    }

    if ($Iscc) {
        $IssPath = Join-Path $RepoRoot 'installer\PCControlUltimate-Setup.iss'
        $InstallerOutDir = Join-Path $RepoRoot 'publish\installer'
        New-Item -ItemType Directory -Path $InstallerOutDir -Force | Out-Null

        & $Iscc "/DSourceDir=$PublishDir" "/DOutputDir=$InstallerOutDir" $IssPath
        if ($LASTEXITCODE -eq 0) {
            $SetupExe = Join-Path $InstallerOutDir 'PCControlUltimate_Setup_x64_v2.5.exe'
            if (Test-Path $SetupExe) {
                Write-Host "  -> Instalador profissional gerado em: $SetupExe" -ForegroundColor Green
                Write-Host '[5/5] Abrindo o Assistente de Instalacao do Windows (.EXE)...' -ForegroundColor Cyan
                Start-Process -FilePath $SetupExe
                Write-Host '  -> Assistente de instalacao iniciado!' -ForegroundColor Green
                exit 0
            }
        }
    }

    Write-Host '  -> Inno Setup 6 nao disponivel neste PC; prosseguindo com Instalacao Direta Rapida...' -ForegroundColor Yellow
}

Write-Host '[4/5] Instalando aplicativo no Windows e criando atalhos...' -ForegroundColor Cyan
$InstallDir = Join-Path $env:LOCALAPPDATA 'PCControlUltimate\App'

Get-Process -Name 'PCControlUltimate.App' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400

if (Test-Path $InstallDir) {
    Remove-Item -Path $InstallDir -Recurse -Force
}
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -Path (Join-Path $PublishDir '*') -Destination $InstallDir -Recurse -Force

$InstalledExe = Join-Path $InstallDir 'PCControlUltimate.App.exe'
$IconPath = Join-Path $RepoRoot 'src\PCControlUltimate.App\Assets\pc-control.ico'
$InstalledIcon = Join-Path $InstallDir 'pc-control.ico'
if (Test-Path $IconPath) {
    Copy-Item -Path $IconPath -Destination $InstalledIcon -Force
}

$WshShell = New-Object -ComObject WScript.Shell

$DesktopPath = [Environment]::GetFolderPath('Desktop')
$DesktopShortcut = $WshShell.CreateShortcut((Join-Path $DesktopPath 'PC Control Ultimate.lnk'))
$DesktopShortcut.TargetPath = $InstalledExe
$DesktopShortcut.WorkingDirectory = $InstallDir
$DesktopShortcut.Description = 'PC Control Ultimate - Otimizacao e Monitoramento Real de Hardware'
if (Test-Path $InstalledIcon) { $DesktopShortcut.IconLocation = $InstalledIcon }
$DesktopShortcut.Save()

$StartMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'PC Control Ultimate'
New-Item -ItemType Directory -Path $StartMenuDir -Force | Out-Null
$StartShortcut = $WshShell.CreateShortcut((Join-Path $StartMenuDir 'PC Control Ultimate.lnk'))
$StartShortcut.TargetPath = $InstalledExe
$StartShortcut.WorkingDirectory = $InstallDir
$StartShortcut.Description = 'PC Control Ultimate - Otimizacao e Monitoramento Real de Hardware'
if (Test-Path $InstalledIcon) { $StartShortcut.IconLocation = $InstalledIcon }
$StartShortcut.Save()

Write-Host "  -> Instalado em: $InstallDir" -ForegroundColor Green

Write-Host '[5/5] Iniciando PC Control Ultimate...' -ForegroundColor Cyan
Start-Process -FilePath $InstalledExe -WorkingDirectory $InstallDir
Write-Host '  -> Aplicativo iniciado com sucesso!' -ForegroundColor Green
