# Valve

A private, single-owner trumpet music library for tablet and desktop. Search by title, composer or band, organize setlists, and track the dates you received and last played each piece. Add PDF pages and photos in sequence, rotate or reorder them, and choose a print or upload your own cover.

## Instrument parts

Choose a trumpet or cornet part from the arrow in the Instrument part field, or type your own label. In the library and favorites, choose **Instrument part** from the sort menu. Trumpet and cornet come first, followed by other instruments and then pieces without a part. Numbered parts sort numerically within each instrument. The original spelling stays visible, and equivalent labels such as “1st Trumpet” and “Trumpet 1” sort and filter together. Use **Search options → Instrument part** to show one part across your bands.

## On the stand

Open a score and enter full screen. Use the left and right sides to turn, or switch to continuous scrolling. Two-page mode advances one sheet at a time. The center reveals the controls. Reading preferences and resume positions stay on the device.

## Hosting

Valve uses Next.js with Node.js 24. Its access boundary is **Vercel Authentication on All Deployments**, including production domains. Everyone allowed through that boundary can edit the same library. Keep access restricted to the owner. Do not expose the server directly or enable a public alias without adding application authentication.

1. Import this repository as a Next.js project in Vercel. Enable Vercel Authentication for **All Deployments** before enabling the app.
2. Connect a dedicated **private** Vercel Blob store. The SDK uses the credentials injected by the integration. Keep all credentials server-side.
3. Set the production environment variable `VALVE_PRIVATE_PROJECT=enabled` after verifying protection. Optionally set `VALVE_OWNER_NAME` for the account menu. The flag is a configuration check, not a password. Unconfigured deployments and Vercel previews cannot access the library through the app.
4. Deploy the main branch. Verify a signed-out request to the production domain requires Vercel sign-in before uploading music.

The eight removable practice pieces are bundled in `app/practice.json` and `public/scores`. Edits and setlists live in `music/catalog.json` in Blob. Uploaded pages and covers are private JPEG objects under each piece ID. Valve checks catalog versions on write to avoid silently replacing concurrent edits. A new store starts an independent library.

## Local development

Use a separate private development Blob store with no personal data. Place its `BLOB_READ_WRITE_TOKEN` and `VALVE_PRIVATE_PROJECT=enabled` in an untracked `.env.local`. Use only a trusted machine and bind to loopback, since the Vercel login screen runs on the hosted platform.

```sh
npm ci
npm run dev -- --hostname 127.0.0.1
npm run typecheck
npm test
npm run build
```

The browser processes PDFs locally with PDF.js and generates exports with pdf-lib. The browser assets and their license files are in `public/pdfjs`, with font files in `public/fonts`.
