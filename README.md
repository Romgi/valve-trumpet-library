# Valve

A single-owner trumpet music library for tablet and desktop. Search by title, composer or band, organize setlists, and track the dates you received and last played each piece. Add PDF pages and photos in sequence, rotate or reorder them, and choose a print or upload your own cover.

## Instrument parts

Use **Edit piece and parts** to add a score to an existing piece. Choose a preset or type a name, then add PDFs or photos to that part. **Add part** starts a separate set of pages. Switch between the tabs to check page order before saving. Titles, covers, notes, bands and dates belong to the whole piece.

The first score becomes **My part**, including when you open an older single-part piece. Choose **Set as my part** in the editor or piece details to change the assignment. Tap a cover or title to see piece details, then choose **Perform**. The assigned score is preselected unless you filtered for another part. The part menu under a cover selects a score in piece details. On the stand you can switch scores without changing your assignment. Use the part selector in piece details to resume that part alone. Open **More options** to download the selected part as a PDF.

In the library or favorites, sort by **Instrument part** to group pieces by assignment. Numbered parts sort numerically. **Search options → Instrument part** finds every piece containing that part and opens the matching score. Select **Only when it’s my part** to narrow the results to your assignments. Equivalent labels such as “1st Trumpet” and “Trumpet 1” sort and filter together while keeping their original spelling.

## Recordings

Tap a title or cover and choose **Add audio**. Pick one or more files, name them, preview or reorder them, and choose **Save changes**. Use **Manage audio** to add more, rename, change sharing or remove a file. You can also attach recordings while adding or editing a piece. Recordings belong to the whole piece and are available across its parts.

**Only you can listen by default.** Select **Share with viewers** on an individual recording and save to make that track available to everyone who can see the piece. Uncheck it and save to stop new playback requests. People might already have saved or buffered audio, including embedded metadata.

Tap a recording to play or pause it. Drag the playhead, rewind ten seconds, slow down or loop a track. Tap **Perform** to keep listening on the stand. Tap the middle of the sheet, then the headphones to adjust playback. Exiting the stand pauses the track.

Attach up to 50 files per piece, each up to 200 MB. Accepted formats include MP3, M4A, WAV, AAC, OGG, OGA, Opus, FLAC and WebM audio. Playback depends on the browser's codec support. MP3 is a good choice for sharing.

## Resources

Open **Resources → Add resource** to combine PDFs and photos into a study book, scale sheet or other practice material. Each resource can hold up to 500 pages. Choose a category or type your own. Custom categories stay available while they are in use. Search by title, author, category or practice notes. Pin frequently used items to keep them at the top.

Tap a cover to resume on this device. Under the three-dot menu, choose **Start from page 1** to start over, edit the resource or download the pages as a PDF. Bookmark `/?view=resources` to go straight to this section. Resources stay separate from pieces, band filters and setlists.

## On the stand

Open a score and enter full screen. Use the left and right sides to turn, or switch to continuous scrolling. Two-page mode advances one sheet at a time. The center reveals the controls. Reading preferences and resume positions stay on the device.

## Sharing

The public link opens a read-only library. Readers can search pieces, switch parts, play setlists and open resources. The server omits personal notes, dates, favorites, assignments and access settings from their responses. The browser can still capture anything displayed on a page, including handwritten notes already in an image. Only share files meant for the audience.

Choose **Sign in** and use the administrator's Google account to edit. Under **Manage access → Who can view**, choose **Anyone with the link** or **Only approved accounts**. The latter limits reading to the owner and the Gmail or Google Workspace accounts on the approved list. Adding or removing a reader sends no email. No reader can edit. Access checks apply to each new request. Changing access cannot recall pages already received. Signing out reloads other open Valve tabs on that device, so save any drafts first.

## Hosting

Valve uses Next.js on Node.js 24. Start with Vercel Authentication on **All Deployments**. Keep earlier builds without app authentication behind Vercel protection, including during any rollback.

1. Connect a dedicated **private** Vercel Blob store. Keep all credentials server-side. Only deploy with production data on a trusted project.
2. Register a Google web OAuth client with the exact production origin as its authorized JavaScript origin. Set the application homepage and its `/privacy` URL in Google Auth Platform. Add the exact HTTPS URL for `/api/session/google` as an authorized redirect URI. Google Identity Services uses a full-page redirect with a popup retry and requires no OAuth client secret.
3. Configure production-only environment variables. Set `VALVE_PRIVATE_PROJECT=enabled`, `GOOGLE_CLIENT_ID`, `VALVE_ADMIN_EMAIL` and a sensitive `VALVE_SESSION_SECRET` generated from at least 32 random bytes encoded as base64url. Only the verified owner address can make changes. Set `VALVE_PUBLIC_READ=enabled` to begin with public viewing. Otherwise access starts restricted. Saved settings in `permissions/readers.json` take precedence. Previews cannot access the library.
4. Verify the production domain points to the build with application authentication before switching to Vercel Standard Protection for generated deployments. Verify that the public domain enforces the selected viewing policy, rejects anonymous writes and keeps the sharing settings private. Restore **All Deployments** before reverting to an earlier build without these checks.

The eight removable practice pieces are bundled in `app/practice.json` and `public/scores`. Edits and setlists live in `music/catalog.json` in Blob. Uploaded pages and covers are private JPEG objects under each piece ID. Recordings are uploaded directly to private Blob storage under `audio/<piece-id>/` with short-lived, owner-authorized upload URLs. Connect the Blob integration with `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` in production for the signed upload flow. The playback endpoint checks the saved sharing setting before returning audio, including on byte-range requests. Valve checks catalog versions on write to avoid silently replacing concurrent edits. A new store starts an independent library.

If a save is interrupted, leave the editor open and tap Save again. Valve reuses uploaded pages and recognizes a repeat of the same save. Independent changes, such as adding a part while marking a piece as played, can be combined. If both edits changed the same field or score, Valve keeps the draft open and protects the saved version. Copy any unsaved changes you want to keep before closing the editor to review the saved version.

## Local development

Use a separate private development Blob store with no personal data. Place its `BLOB_READ_WRITE_TOKEN` and `VALVE_PRIVATE_PROJECT=enabled` in an untracked `.env.local`. For local reading, set `VALVE_PUBLIC_READ=enabled`. Use a separate development OAuth client, session secret and admin address to test editing on a trusted local origin that supports Secure cookies.

```sh
npm ci
npm run dev -- --hostname 127.0.0.1
npm run typecheck
npm test
npm run build
```

The browser processes PDFs locally with PDF.js and generates exports with pdf-lib. The browser assets and their license files are in `public/pdfjs`, with font files in `public/fonts`.
