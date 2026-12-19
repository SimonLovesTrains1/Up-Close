# Up Close

A daily painting-guessing game for the family. Everyone gets the same zoomed-in detail each day and has six guesses; each miss zooms out. Results go on a shared family scoreboard.

## How it's built

- `public/` is the website: `index.html` plus the painting images in `public/img/`.
- `netlify/functions/api.mjs` is the scoreboard. It stores players, results and paintings added through the Curator tab in Netlify Blobs, so there's no separate database to run.

## Setting it up on Netlify

1. In Netlify, choose **Add new site → Import an existing project → GitHub**, and pick this repo. Leave the build settings as they are (`netlify.toml` already sets them).
2. In **Site configuration → Environment variables**, add `FAMILY_CODE` with the passcode the family will type in (letter case doesn't matter). Without it, anyone with the link can post scores.
3. Redeploy once after adding the variable (**Deploys → Trigger deploy**).

## Adding paintings

Anyone with the passcode can add one in the **Curator** tab; it becomes the puzzle on the next free day. Built-in paintings live in the `PAINTINGS` list in `public/index.html`, with images in `public/img/<id>.jpg`.
