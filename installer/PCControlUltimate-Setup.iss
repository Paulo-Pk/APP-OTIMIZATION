; ============================================================================
; PC CONTROL ULTIMATE - Inno Setup 6 Professional Windows x64 Installer Script
; feito por Paulo_PK
; ============================================================================

#ifndef AppVersion
  #define AppVersion "2.5.0"
#endif

#ifndef SourceDir
  #define SourceDir "..\publish\win-x64"
#endif

#ifndef OutputDir
  #define OutputDir "..\publish\installer"
#endif

[Setup]
AppId={{8F5E3B9A-7C42-4D1B-A9F0-2E6C1A4B8D25}
AppName=PC CONTROL ULTIMATE
AppVersion={#AppVersion}
AppVerName=PC CONTROL ULTIMATE {#AppVersion}
AppPublisher=Paulo_PK
AppPublisherURL=https://github.com/Paulo-Pk/APP-OTIMIZATION
AppSupportURL=https://github.com/Paulo-Pk/APP-OTIMIZATION
DefaultDirName={autopf}\PC Control Ultimate
DefaultGroupName=PC Control Ultimate
AllowNoIcons=yes
OutputDir={#OutputDir}
OutputBaseFilename=PCControlUltimate_Setup_x64_v2.5
SetupIconFile=..\src\PCControlUltimate.App\Assets\pc-control.ico
UninstallDisplayIcon={app}\PCControlUltimate.App.exe
UninstallDisplayName=PC CONTROL ULTIMATE {#AppVersion}
WizardStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=force
RestartApplications=no
DisableProgramGroupPage=yes

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "portable.mode,PortableData\*"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\PC CONTROL ULTIMATE"; Filename: "{app}\PCControlUltimate.App.exe"; IconFilename: "{app}\PCControlUltimate.App.exe"
Name: "{group}\{cm:UninstallProgram,PC CONTROL ULTIMATE}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\PC CONTROL ULTIMATE"; Filename: "{app}\PCControlUltimate.App.exe"; IconFilename: "{app}\PCControlUltimate.App.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\PCControlUltimate.App.exe"; Description: "{cm:LaunchProgram,PC CONTROL ULTIMATE}"; Flags: nowait postinstall skipifsilent