@echo off
chcp 65001 >nul
title PC CONTROL ULTIMATE v2.5.0 - Gerar Versao Portatil (Sem Instalacao)
color 0B

echo ============================================================================
echo   PC CONTROL ULTIMATE v2.5.0 - GERADOR DE VERSAO PORTATIL (SEM INSTALAR)
echo   feito por Paulo_PK
echo ============================================================================
echo.
echo Compilando a versao portatil com arquivo portable.mode...
echo Todos os dados ficarao na propria pasta (PortableData\), sem instalar no Windows.
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-windows.ps1" -Mode Portable
set EXIT_CODE=%ERRORLEVEL%

echo.
if %EXIT_CODE% NEQ 0 (
    color 0C
    echo [ERRO] O processo foi interrompido (codigo %EXIT_CODE%).
    echo Leia a mensagem acima para detalhes.
    echo.
    pause
    exit /b %EXIT_CODE%
)

color 0A
echo ============================================================================
echo   VERSAO PORTATIL PRONTA!
echo   Pasta pronta: PCControlUltimate-Portable-x64\PCControlUltimate.App.exe
echo   ZIP portatil: PCControlUltimate-Portable-win-x64-v2.5.zip
echo ============================================================================
echo.
pause
exit /b 0
