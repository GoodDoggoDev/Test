# AuroraClient — source and Windows build

A Qt 6/PySide6 Windows launcher with KeyAuth, an animated interface and Minecraft Java detection. The DLL is not embedded. After KeyAuth authentication through the website Worker, each Inject click downloads the DLL from a private Cloudflare R2 bucket and checks the Worker-provided SHA-256 digest. It then writes the DLL to Windows Temp for the normal LoadLibraryW loader.

Private download endpoint: https://auroraclient.cc/api/launcher/dll/latest

To publish an update, create a non-draft, non-prerelease release in that repository and attach exactly one `.dll` asset (its name can change). GitHub must supply its SHA-256 `digest` in release metadata. Internet access is required each time; missing or multiple DLL assets, missing digests, digest mismatches, rate limits and network errors prevent loading. The URL is checked for HTTPS and the expected repository, and the download has a size limit.

**Trust:** The expected hash and file both come from GitHub. The check detects mismatches but does not independently authenticate the DLL or prove it is safe. Anyone able to publish a release in that repository can cause AuroraClient to download and load their DLL. Secure the GitHub account and review releases. A stronger design would verify signatures using a separately protected signing key.

## Build on Windows

1. Install 64-bit Python 3.11 with the `py` launcher and internet access.
2. Run `build.bat` in this directory. It creates a virtual environment, installs `requirements.txt` and creates `dist\AuroraClient.exe`.
3. The bundled `*_asset.py` modules contain embedded copies of the included font, icon and profile GIF. Font Awesome is covered by FONTAWESOME-LICENSE.txt; the included KeyAuth example by KEYAUTH-LICENSE.

`main.py` contains the UI, release downloader, process detection and Windows loader; `auth_client.py` sends the KeyAuth login to the Worker; the Worker implements the KeyAuth 1.3 flow and verifies signed responses; `secure_store.py` uses Windows DPAPI for saved license keys. The KeyAuth application name, owner ID and version are in `main.py`. Do not put private application secrets in the executable. The profile GIF comes from https://tenor.com/bIBTj.gif.

## Important limitations

- This updates the DLL, not the injector EXE itself.
- The DLL is written to Windows Temp. Aurora tries to delete it immediately after the remote load completes. If it is locked, or the load times out, a helper waits for Minecraft to close and retries for up to 24 hours; the app also retries on later launches. Deletion is not guaranteed: crashes, permissions, long-running clients and interruptions can leave the file. Windows may retain traces or page data. PyInstaller one-file mode also extracts runtime files to a temp folder.
- The DLL's safety and compatibility with Minecraft have not been verified. The EXE was built under Wine; authentication and actual injection on Windows/Minecraft are not fully tested. Only load DLLs you trust.
- The license key is saved only after successful authentication if the checkbox is enabled, encrypted for the current Windows account with DPAPI. Uncheck to remove it. The 2FA code is not saved.
- Logs are in-memory only. Client detection is heuristic; if multiple matches are found, close extras. Status labels are owner-reported rather than live verification and are not a guarantee against detection or bans.
