# deemix-gui-web

A web page for [deemix](https://gitlab.com/remixdev/deemix-py). It runs on your own machine and gives you:

- a music library of your downloaded tracks, with search and playback
- a download queue with progress and cancel
- Deezer charts, search, albums, artists and your playlists
- share links for playlists (links to Deezer tracks only, no files)

## What it needs

- Node.js 20.19.2 or newer, plus pnpm
- the `deemix` command line tool on your `PATH`
- a Deezer ARL token for your own account (you enter it on the login screen; the server keeps it and never sends it to the browser)

Install deemix with pip:

```sh
python3 -m venv ~/.local/venvs/deemix
~/.local/venvs/deemix/bin/pip install deemix
ln -sf ~/.local/venvs/deemix/bin/deemix ~/.local/bin/deemix
```

## Desktop app

The app in `apps/desktop` is an Electron window around the same web page. It carries its own deemix, Python and ffmpeg, so the installed app needs no Python, pip or deemix on the machine.

```sh
pnpm desktop        # build and run it
pnpm desktop:pack   # Linux program folder, in apps/desktop/release
```

Build each installer on its own system, because PyInstaller packs the machine it runs on:

```sh
pnpm --filter @deemix-gui-web/desktop dist:win
pnpm --filter @deemix-gui-web/desktop dist:mac
```

Both commands first run `scripts/build-runtime.mjs`. It downloads a standalone Python, installs deemix into it, packs the two with PyInstaller, and adds a static ffmpeg. The result is in `apps/desktop/runtime` and electron-builder copies it into the app.

GitHub Actions does the same on `windows-latest`, `macos-latest` (Apple Silicon) and `macos-15-intel` (Intel). The workflow `.github/workflows/desktop-installers.yml` runs the Windows installer, mounts the macOS images, then checks the bundled deemix and ffmpeg inside them. It keeps each installer as an artifact. Start it by hand from the Actions tab, or let a change under `apps/` start it. A `v*` tag, for example `v1.0.0`, makes a GitHub release with the three installers. The files are not signed, so Windows and macOS ask for a confirmation on the first start.

## Install

```sh
pnpm install --package-import-method=copy
```

If Node.js blocks pnpm, enable it first with `corepack enable`.

## Start it

For development, start both parts:

```sh
pnpm dev
```

Then open http://localhost:3000. The API listens on port 6595.

For a normal run:

```sh
pnpm build
pnpm start
```

Then open http://localhost:6595. Set `PORT` to change the port.

## Access password (off by default)

The app has **no access password by default**. Any device on your network can open it.

If you set a password in an earlier version, it stays on until you press **Remove password**.

To keep other people out:

1. Open **Settings** on the computer that runs the server.
2. Type a password of 8 to 200 characters.
3. Press **Set password**.

After that, this computer still opens the app without a password. Every other device asks for the password once, then stays unlocked for 30 days. Open `http://<address of this computer>:6595` on the phone or tablet.

To turn the password off again, open **Settings** and press **Remove password**. The app then opens for every device on the network again.

When you open Settings from another device and no password is set, a short warning reminds you that the app is open on the network.

The server keeps only a hash of the password, made with scrypt, never the password itself. The browser keeps a signed cookie. A new password logs the other devices out.

The `HOST` variable picks the network address to listen on; the default is all of them.

With no password, another device on your network can browse your library and play music. It cannot change the account, change settings, log out, or start downloads: those actions work only on the computer that runs the server. Set a password to use them from another device.

## Share links

The **Share link** button on a playlist makes a link that holds Deezer tracks only. Pick 7, 30 or 90 days, or no expiry. You can revoke a link in Settings, or on the share page while you are logged in. An expired or revoked link stops working for everyone.

## If a playlist fails

Some playlists stop inside deemix with an error. When that happens, the app puts the tracks of the playlist in the queue one by one, so you still get the music. A playlist is split only once, and a login problem is not split.

## Checks

```sh
pnpm typecheck
pnpm test
```

## Where things go

- settings: `~/.deemix-gui-web/config.json`
- share links: `~/.deemix-gui-web/shares.json`
- download queue: `~/.deemix-gui-web/queue.json` (it comes back after a restart)
- downloads: `~/Music/deemix` (you can change it in settings)

`DEEMIX_GUI_DATA_DIR` changes the settings folder. `DEEMIX_DATA_DIR` changes the folder that deemix uses.

## License

GNU General Public License, version 3 or any later version (GPL-3.0-or-later). See [LICENSE](LICENSE).

[deemix](https://gitlab.com/remixdev/deemix-py) uses the same license, so this app and deemix fit together. If you distribute a changed version, you must share your changes under the same license.
