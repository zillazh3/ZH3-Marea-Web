# Privacy and storage

ZH3 Marea has no user accounts and stores no personal data on a server. Everything the app remembers lives in the browser, for
this origin only. This file is the engineering reference behind the public pages `/privacidad/` and `/en/privacy/`: change both
together.

## What is stored, and where

| Store                         | Key / name                              | Content                                                                    | Removed by                         |
| ----------------------------- | --------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------- |
| IndexedDB `zh3marea`          | `projects`, `projectFiles`              | Library/project metadata; Spicy projects store references without lyric text | Delete a project; wipe             |
| IndexedDB `zh3marea`          | `presets`, `presetThumbs`               | User Corrientes presets and their thumbnails                               | Delete a preset; wipe              |
| IndexedDB `zh3marea`          | `exportHistory`                         | Export metadata and PNG thumbnails (cap: 50 entries)                       | Delete an export; wipe             |
| IndexedDB `zh3marea`          | `lyricsCache`                           | LRCLIB responses only (7-day TTL); legacy Spicy entries are removed on open | Wipe                               |
| IndexedDB `zh3marea`          | `coverCache` (or `localStorage` fallback `zh3marea.coverCache`) | Deezer cover/metadata enrichment by normalized key (30-day hit, 24-hour miss) | Wipe                               |
| localStorage                  | `spicyKey`                              | Optional public Spicy override; legacy IndexedDB keys migrate here          | Clear Advanced override; wipe      |
| OPFS                          | `audio/<projectId>`, `exports/<name>`   | Imported audio files and exported MP4s                                     | Delete a project or export; wipe   |
| localStorage                  | `zh3marea.preferences`                  | Theme, language, menu, experimental flags                                  | Wipe                               |
| localStorage                  | `zh3marea.exportPrefs`                  | Export panel defaults                                                      | Wipe                               |
| localStorage                  | `zh3marea.backup`                       | Which projects were exported, and when the backup reminder was last shown  | Wipe                               |
| localStorage                  | `zh3marea.storageMigrationVersion`      | One-time cleanup migration marker (clears any legacy Spotify keys/tokens)  | Wipe                               |
| Cache Storage + service worker | `zh3marea-<hash>`, registration on `/app/` | Offline copy of the app code (no user data)                             | Wipe (the app registers it again)  |

"Wipe" is Ajustes → "Borrar todos mis datos" (`src/features/storage/wipe.ts`): it unregisters the service worker, deletes
the caches and the IndexedDB database, empties OPFS, clears `localStorage` and `sessionStorage`, then reloads `/app/`.
Clearing the site's data from the browser settings has the same effect.

The `.marea.json` backup ("Descargar .marea.json" in Biblioteca) holds style and cover. Spicy projects use the separate
`marea.web-reference` schema and store a song reference without lyrics; reopening requires a network connection. Other
projects retain their existing embedded lyrics. Audio is never included: it stays in OPFS.

Spicy responses, including misses, are cached only in memory for the current session and concurrent requests are deduplicated.
No Spicy lyrics are persisted, so there is no retained lyric payload requiring a seven-day expiry. Existing recognizable
Spicy project bodies and thumbnail text are converted to references when the database opens, and any legacy Spotify credentials
(`secrets/spotifyClientId`, `secrets/spotifyRefreshToken`, `secrets/spotifyToken`, `sessionStorage['zh3marea.spotify.pkce']`)
are scrubbed on open. Exported MP4s and their rendered thumbnails remain video artifacts and include mandatory provider
attribution. The service worker caches same-origin app assets only and never caches provider responses. No endpoint or raw
lyric download is provided.

## External requests

Most requests go directly from the browser; Deezer search goes through a stateless Cloudflare Worker route (`/api/deezer/*`)
because `api.deezer.com` does not send browser CORS headers:

| Origin / Route                | Why                                                  | When                                 |
| ----------------------------- | ---------------------------------------------------- | ------------------------------------ |
| `https://lrclib.net`          | Lyrics search (title, artist, album, duration)       | Whenever the user searches lyrics    |
| `https://api.spicylyrics.org` | Syllable lyrics by Spotify, ISRC, or Apple Music id (track ids only, never the typed query) | Opening links/IDs/reference projects, testing an override, and checking visible search rows for syllable lyrics |
| `/api/deezer/*` → `https://api.deezer.com` | Stateless, no-logging edge-cached proxy for cover art, canonical artist/title and the track ISRC | Lazy enrichment of search rows and missing covers |
| `https://cdn-images.dzcdn.net` | Album covers (shown in Search and downloaded into the project) | On visible enriched search rows and Create clip |
| `https://open.spotify.com/oembed`, `https://i.scdn.co`, `https://image-cdn-ak.spotifycdn.com` | Public oEmbed title and cover art (no login/App ID) | When pasting a Spotify track link/URI |
| `https://itunes.apple.com`, `https://*.mzstatic.com` | Public iTunes Lookup metadata and cover art; Search (artist and title of visible results) to find an Apple Music id | When pasting or resolving an Apple Music track, and for visible search rows without a Deezer ISRC |

The landing and privacy pages contact no third party. The headers that allow these origins are in `public/_headers`.
