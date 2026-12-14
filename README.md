# Obsidian Plugins

Monorepo containing two independent Obsidian plugins sharing only the root `dist/` output folder:

- [`pilot/`](./pilot) — **Go Pilot** (`obsidian-pilot`)
- [`sync/`](./sync) — **onsync** (`onsync`)
- [`dist/`](./dist) — Shared packaged plugin zips (`go-pilot.zip`, `onsync.zip`)

## Build & Package

Each plugin is self-contained with its own dependencies, tests, and build scripts:

```bash
# Go Pilot
cd pilot
npm install
npm test
npm run package   # outputs ../dist/go-pilot.zip

# onsync
cd sync
npm install
npm test
npm run package   # outputs ../dist/onsync.zip
```
