# Up Close

A daily painting-guessing game for the family. Everyone gets the same zoomed-in detail each day and has six guesses; each miss zooms out. Results go on a shared family scoreboard.

## How it's built

- `public/` is the website: `index.html` plus the painting images in `public/img/`.
- `netlify/functions/api.mjs` is the scoreboard. It stores players, results and paintings added through the Curator tab in Netlify Blobs, so there's no separate database to run.

## Setting it up on Netlify

1. In Netlify, choose **Add new site → Import an existing project → GitHub**, and pick this repo. Leave the build settings as they are (`netlify.toml` already sets them).
2. In **Site configuration → Environment variables**, add `FAMILY_CODE` with the passcode the family will type in (letter case doesn't matter). Without it, anyone with the link can post scores.
3. Redeploy once after adding the variable (**Deploys → Trigger deploy**).

## Museum paintings

About 95 more paintings are listed in `scripts/art-list.mjs`. Each time Netlify builds the site, `scripts/fetch-art.mjs` looks them up in the Art Institute of Chicago and Metropolitan Museum open-access collections, downloads the public-domain images into `public/art/`, and writes `public/art.json`. A painting that doesn't match its title, artist and date exactly is skipped rather than guessed; the build log lists any that were skipped.

Check them at `/review.html`: answers stay hidden until you tap one, and **Hide from game** takes a painting out of the rotation for everyone.

The first 19 days (Dec 1–19, 2026) keep their original paintings; later days mix the rest of the originals with the museum paintings.

## Adding paintings

Anyone with the passcode can add one in the **Curator** tab; it becomes the puzzle on the next free day. Built-in paintings live in the `PAINTINGS` list in `public/index.html`, with images in `public/img/<id>.jpg`.
