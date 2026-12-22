# Sun Path as a Windows screensaver

`SunPath.scr` is the website's screensaver mode in a single file, for Windows 10 and 11.

## Install

1. Copy `SunPath.scr` somewhere it can stay, such as Documents.
2. Right-click it and choose **Install** (on Windows 11: **Show more options** > **Install**).
3. Choose how long to wait in the window that opens, then **OK**.

Windows may warn about an unknown publisher, because the file isn't signed: **More info** > **Run anyway**.

Move the mouse or press any key to leave it. On several screens, the globe is on the main one and the rest go black.
The page itself works offline; only the weather needs the internet.

To remove it, choose another screensaver in Windows, then delete the file and `%LOCALAPPDATA%\SunPathScreensaver`.

## Build

With the .NET SDK (6 or later): `dotnet build SunPath.csproj -c Release`, which writes `dist/SunPath.scr`.
Or run the **Windows screensaver** workflow on GitHub, which also runs it on Windows and keeps a screenshot.
Build it again after changing the website, since the page is packed inside.
