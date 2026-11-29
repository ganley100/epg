# Game Library

A Windows app for your GOG and Steam games. It lists every version, every language and every installer separately, and installs each copy you pick into its own folder, so you can keep 1.32 (English) next to 1.10 (German) and play either one.

![Game Library](docs/screenshot.png)

## Run it

On a Windows PC with [Node.js](https://nodejs.org) 20 or newer:

```
cd game-library
npm install
npm start
```

To build a normal Windows installer and a portable .exe in `dist/`: `npm run dist`.

## GOG

Click **Sign in** (bottom left). GOG's own login page opens, and the app never sees your password. Click a game to see:

- **Versions:** every build GOG has published (betas included), newest first. Click **Choose...** on one, tick the languages you want and any DLC you own, then **Install this version**. Files come straight from GOG's servers, only for the languages you picked. Downloads resume if they're stopped.
- **Offline installers:** each installer (per language and version), patch, language pack and extra is its own row. **Download** saves the files. **Install** also runs the installer silently into the copy's folder.
- **DLC:** which DLC you own.

Very old builds that use GOG's original format can't be installed per version. Use their offline installer instead.

## Steam

In **Settings**, add a free [Steam Web API key](https://steamcommunity.com/dev/apikey) and your profile name or SteamID. Your profile's "Game details" privacy setting must be Public. Your Steam games then appear in the library.

To install separate copies (a branch, a single language or an exact old version), install Valve's [SteamCMD](https://developer.valvesoftware.com/wiki/SteamCMD) and set its path and your Steam user name in Settings. Then, on a Steam game:

1. Click **Sign in to SteamCMD** once. A console window opens where you type your password and Steam Guard code. Nothing is typed into this app.
2. Click **Load from SteamCMD**.
3. Pick from the tabs:
   - **Branches:** public, beta and so on, each installed into its own folder, in the language you choose.
   - **Language depots:** each depot listed separately. **Old version...** takes a manifest ID (listed on SteamDB) to download that exact old build.
   - **Steam client:** install or play the normal copy through Steam.

## Playing

Every installed copy has its own **Play** button. GOG copies start from the launch info GOG ships with each build. For a copy without launch info, Play asks you once which .exe to start. Steam's own copies start through the Steam client.

## Xbox

Current Xbox consoles (Series X|S, One) can't run GOG or Steam games natively. These are Windows programs, and the console only runs Xbox games (plus sandboxed UWP apps in Dev Mode). Ways to play them on the TV with the Xbox:

- **Stream from this PC:** run Sunshine on the PC and Moonlight on the Xbox (Dev Mode).
- **DOS and ScummVM classics from GOG:** RetroArch in Xbox Dev Mode runs these natively with its DOSBox Pure or ScummVM core.
- **Buy the Xbox version** where the game is also sold on the Xbox store.

## Where things go

`<Install folder>\<GOG or Steam>\<Game>\<Version> [<Languages>]`. You can change the install folder in Settings.

## Tests

`npm test` runs the core logic without Electron or network: choosing depots, assembling a build from compressed chunks, resuming, SteamCMD parsing.
