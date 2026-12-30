# Valve

A private, single-owner trumpet music library for tablet and desktop. Search by title, composer or band, organize setlists, and track the dates you received and last played each piece. Add PDF pages and photos in sequence, rotate or reorder them, and choose a print or upload your own cover.

## Instrument parts

Use **Edit piece and parts** to add a score to an existing piece. Choose a preset or type a name, then add PDFs or photos to that part. **Add part** starts a separate set of pages. Switch between the tabs to check page order before saving. Titles, covers, notes, bands and dates belong to the whole piece.

The first score becomes **My part**, including when you open an older single-part piece. Choose **Set as my part** in the editor or piece details to change the assignment. Covers and setlists normally open your assigned score. The part menu under a cover or at the top of the stand opens another score without changing your assignment. Use the part selector in piece details to resume or download that part alone.

In the library or favorites, sort by **Instrument part** to group pieces by assignment. Numbered parts sort numerically. **Search options → Instrument part** finds every piece containing that part and opens the matching score. Select **Only when it’s my part** to narrow the results to your assignments. Equivalent labels such as “1st Trumpet” and “Trumpet 1” sort and filter together while keeping their original spelling.

## Resources

Open **Resources → Add resource** to combine PDFs and photos into a study book, scale sheet or other practice material. Each resource can hold up to 500 pages. Choose a category or type your own. Custom categories stay available while they are in use. Search by title, author, category or practice notes. Pin frequently used items to keep them at the top.

Tap a cover to resume on this device. Under the three-dot menu, choose **Start from page 1** to start over, edit the resource or download the pages as a PDF. Bookmark `/?view=resources` to go straight to this section. Resources stay separate from pieces, band filters and setlists.

## On the stand

Open a score and enter full screen. Use the left and right sides to turn, or switch to continuous scrolling. Two-page mode advances one sheet at a time. The center reveals the controls. Reading preferences and resume positions stay on the device.

## Hosting

Valve uses Next.js with Node.js 24. Its access boundary is **Vercel Authentication on All Deployments**, including production domains. Everyone allowed through that boundary can edit the same library. Keep access restricted to the owner. Do not expose the server directly or enable a public alias without adding application authentication.

1. Import this repository as a Next.js project in Vercel. Enable Vercel Authentication for **All Deployments** before enabling the app.
2. Connect a dedicated **private** Vercel Blob store. The SDK uses the credentials injected by the integration. Keep all credentials server-side.
3. Set the production environment variable `VALVE_PRIVATE_PROJECT=enabled` after verifying protection. Optionally set `VALVE_OWNER_NAME` for the account menu. The flag is a configuration check, not a password. Unconfigured deployments and Vercel previews cannot access the library through the app.
4. Deploy the main branch. Verify a signed-out request to the production domain requires Vercel sign-in before uploading music.

The eight removable practice pieces are bundled in `app/practice.json` and `public/scores`. Edits and setlists live in `music/catalog.json` in Blob. Uploaded pages and covers are private JPEG objects under each piece ID. Valve checks catalog versions on write to avoid silently replacing concurrent edits. A new store starts an independent library.

If a save is interrupted, leave the editor open and tap Save again. Valve reuses uploaded pages and recognizes a repeat of the same save. Independent changes, such as adding a part while marking a piece as played, can be combined. If both edits changed the same field or score, Valve keeps the draft open and protects the saved version. Copy any unsaved changes you want to keep before closing the editor to review the saved version.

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
