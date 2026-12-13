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

## Install

```sh
pnpm install --package-import-method=copy
```

If Node.js blocks pnpm, enable it first with `corepack enable`.

## Start it

For development (web page on port 3000, API on port 6595):

```sh
pnpm dev
```

For a normal run:

```sh
pnpm build
pnpm start
```

Then open http://localhost:6595. Set `PORT` to change the port.

## Where things go

- settings: `~/.deemix-gui-web/config.json`
- share links: `~/.deemix-gui-web/shares.json`
- downloads: `~/Music/deemix` (you can change it in settings)

`DEEMIX_GUI_DATA_DIR` changes the settings folder. `DEEMIX_DATA_DIR` changes the folder that deemix uses.
