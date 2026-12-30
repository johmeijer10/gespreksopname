; Installatieprogramma (Inno Setup). Installeert alleen voor de huidige gebruiker: geen beheerdersrechten nodig.
[Setup]
AppId={{6B0E8C1E-6B7F-4D0E-9E5C-2F7C2B1B7A41}
AppName=Gespreksopname
AppVersion=0.2.1
DefaultDirName={localappdata}\Programs\Gespreksopname
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=uitvoer
OutputBaseFilename=Gespreksopname-installatie
SetupIconFile=icoon.ico
UninstallDisplayIcon={app}\Gespreksopname.exe
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "nl"; MessagesFile: "compiler:Languages\Dutch.isl"

[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal"

[Files]
Source: "dist\Gespreksopname\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Gespreksopname"; Filename: "{app}\Gespreksopname.exe"
Name: "{autodesktop}\Gespreksopname"; Filename: "{app}\Gespreksopname.exe"

[Run]
Filename: "{app}\Gespreksopname.exe"; Description: "Gespreksopname starten"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Alleen de spraakmodellen. Gesprekken blijven staan: die verwijder je bewust in de app.
Type: filesandordirs; Name: "{localappdata}\Gespreksopname\modellen"
