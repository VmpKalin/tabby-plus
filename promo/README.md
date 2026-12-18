# Pictures and video for the README

Nothing here is part of the application. It makes the files in `docs/media`.

1. `demo/setup.sh up` starts five throw-away SSH servers in Docker (the image of `test-env`) and makes a
   home folder with an SSH config, an Ansible inventory and a small project in `/private/tmp/tabby-plus-demo`.
   All names and addresses are invented. One server is given a wrong key in `known_hosts` on purpose.
2. `demo/run.sh` starts the application from the checkout with that folder as its home, so nothing of the
   person running it can get into a picture.
3. `node demo/capture.mjs` drives the application over the debugging port and saves screenshots to
   `public/shots` (not committed). Run `demo/setup.sh up` again before every capture: the scenes change the servers.
4. `npm install`, then `npm run stills` and `npm run video` render the README pictures and the video with
   [Remotion](https://www.remotion.dev). `demo/setup.sh down` removes the servers.

The addresses in the Servers panel do not answer, so the result of "Check availability" in the picture is
filled in by the capture script. Everything else is the application doing what the picture shows.

The GIF is made from the video:

```bash
ffmpeg -i out/tabby-plus.mp4 -vf "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none" ../docs/media/tabby-plus.gif
```

If every render ends with a timeout, the browser that Remotion downloads is not drawing (seen on macOS 27).
Point `PROMO_CHROME` at an installed Chrome:

```bash
PROMO_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run video
```

Remotion is not open source: it is free for individuals and small companies, and larger companies need a
licence from its authors. That is why it is used only here and the application does not depend on it.
