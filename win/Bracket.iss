; The installer: for this Windows account only, no administrator. Uninstalling keeps %LOCALAPPDATA%\Bracket (settings, key).
[Setup]
AppId=local.bracket.terminal
AppName=Bracket
AppVersion={#BracketVersion}
DefaultDirName={autopf}\Bracket
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
OutputDir=..\dist\win
OutputBaseFilename=Bracket-Setup
SetupIconFile=..\dist\win\Bracket.ico
UninstallDisplayIcon={app}\Bracket.exe
WizardStyle=modern

[Files]
Source: "..\dist\win\Bracket\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal"

[Tasks]
Name: desktop; Description: "Desktop shortcut"

[Icons]
Name: "{autoprograms}\Bracket"; Filename: "{app}\Bracket.exe"
Name: "{autodesktop}\Bracket"; Filename: "{app}\Bracket.exe"; Tasks: desktop

[Run]
Filename: "{app}\Bracket.exe"; Description: "Open Bracket"; Flags: nowait postinstall skipifsilent
