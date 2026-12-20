# Dreams player

**[Open the player](https://chepash.github.io/dreams/)** (GitHub Pages, without story data)

A web player for animated text stories: layered images moved by curves, text that appears page by
page, music and sound effects on one timeline. TypeScript, Canvas 2D and a WebGL2 screen filter, no
runtime dependencies. The scene is 1280×720 units, scaled to any screen.

The repository holds only code. Story data is prepared locally and is not included
(`player/public/data/` is ignored by git).

## Run

Requires Node.js.

```powershell
cd player
npm install
npm run dev        # development server, http://localhost:5180
npm run build      # static site in player/dist (copies public/data)
```

To open the built site to the local network:

```powershell
npm run preview -- --host 0.0.0.0 --port 5180
```

Other devices then use `http://<computer's LAN address>:5180/`.

## Controls

A press while the text is still appearing shows the whole page, the next one turns it.

| Keyboard and mouse  | Action                   |
| ------------------- | ------------------------ |
| Space, Enter, click | finish or turn the page  |
| ← / →               | previous / next page     |
| Shift+← / Shift+→   | 5 seconds back / forward |
| ↑ / ↓               | show / hide the control bar |
| F                   | fullscreen               |
| G                   | screen filter on/off     |
| D                   | debug overlay            |
| Esc                 | back to the list         |

Moving the mouse shows a faint arrow at the bottom edge; a click on it opens the control bar, which
hides again soon after the mouse leaves it.

| Touch           | Action                      |
| --------------- | --------------------------- |
| Swipe left      | finish or turn the page     |
| Tap ▶           | turn a finished page        |
| Swipe up / down | show / hide the control bar |

## URL parameters

`?dream=dr_01&t=104&debug` opens a story at a given second with the debug overlay.

| Parameter  | Meaning                    |
| ---------- | -------------------------- |
| `dream`    | story id                   |
| `t`        | start time in seconds      |
| `paused`   | start without playing      |
| `nofilter` | turn the screen filter off |
| `debug`    | show the debug overlay     |

## Data

Everything is read from `player/public/data/`; the JSON types are in `player/src/data.ts`.

- `dreams/<id>/timeline.json`: one story.
  - `layers`: images with curve tracks (alpha, position, rotation, size, blur, HSV);
  - `texts`: text keys with start and end, box, font and animation presets;
  - `pages`: the times where playback waits for the reader;
  - `bgm`, `se`, `fades`: music, sound effects and screen fades;
  - `files`: every picture and sound the story uses, with its size in bytes. The player downloads
    them all before it starts.
- `dreams/<id>/tex/`, `dreams/<id>/cover.jpg`: images (WebP) and the cover for the list.
- `presets.json`: text animation presets, as curves.
- `fonts/`: bitmap fonts with glyph tables.
- `filter.json`, `filter/`: screen filter settings and textures.
- `audio/`: music and sound effects (Opus in Ogg).

A curve is a list of `[in, out, arriveTangent, leaveTangent, mode]` points.

## Data tools

`extract/extract.py` writes the data folder. It needs Python 3.12 with Pillow, ffmpeg with libopus on
`PATH` and [vgmstream](https://github.com/vgmstream/vgmstream/releases) in `tools/vgmstream/`. Options:
`python extract/extract.py --help`.

`tools/open_phone.mjs` shows the current build on a phone connected by adb:
`node tools/open_phone.mjs http://<LAN address>:5180/ [story id [seconds]]`.

## License

GPL-3.0, see [LICENSE](LICENSE). `extract/lodreams/cpx.py` and `read_fpi()` in `extract/lodreams/fpi.py`
come from [LostOdysseyRecomp](https://github.com/freefrank/LostOdysseyRecomp) (GPL-3.0).
