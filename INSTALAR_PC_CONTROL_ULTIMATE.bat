@echo off
chcp 65001 >nul
title PC CONTROL ULTIMATE v2.5.0 - Gerar Instalador Padrao Windows (.EXE)
color 0D

echo ============================================================================
echo   PC CONTROL ULTIMATE v2.5.0 - INSTALADOR PADRAO WINDOWS (.EXE SETUP)
echo   feito por Paulo_PK
echo ============================================================================
echo.
echo Compilando o aplicativo e gerando o instalador oficial (Inno Setup .EXE)...
echo (Se desejar a versao sem instalacao, execute CRIAR_VERSAO_PORTATIL.bat)
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-windows.ps1" -Mode Installer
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
echo   CONCLUIDO COM SUCESSO!
echo   Instalador salvo em: publish\installer\PCControlUltimate_Setup_x64_v2.5.exe
echo ============================================================================
echo.
pause
exit /b 0
