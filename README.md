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

Attach up to 50 files per piece, each up to 200 MB. When you save, Valve converts standard mono and stereo PCM or floating-point WAV and native FLAC recordings to MP3 on your device. It uploads only the smaller version. A typical stereo recording uses 160 kbps (about 1.2 MB per minute) and mono uses 96 kbps. Lower sample rates use lower bitrates. Keep your original files for lossless archiving.

MP3, M4A, AAC, OGG, OGA, Opus and WebM audio pass through unchanged. Existing recordings are unaffected. Playback depends on the browser's codec support.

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

1. Use a dedicated private Google Cloud Storage bucket with uniform bucket-level access and public access prevention enforced. Keep recovery settings and billing under review. Configure the production identity as described below.
2. Register a Google web OAuth client with the exact production origin as its authorized JavaScript origin. Set the application homepage and its `/privacy` URL in Google Auth Platform. Add the exact HTTPS URL for `/api/session/google` as an authorized redirect URI. Google Identity Services uses a full-page redirect with a popup retry and requires no OAuth client secret.
3. Configure production-only environment variables. Set `VALVE_PRIVATE_PROJECT=enabled`, `GOOGLE_CLIENT_ID`, `VALVE_ADMIN_EMAIL` and a sensitive `VALVE_SESSION_SECRET` generated from at least 32 random bytes encoded as base64url. Only the verified owner address can make changes. Set `VALVE_PUBLIC_READ=enabled` to begin with public viewing. Otherwise access starts restricted. Saved settings in `permissions/readers.json` take precedence. Previews cannot access the library.
4. Verify the production domain points to the build with application authentication before switching to Vercel Standard Protection for generated deployments. Verify that the public domain enforces the selected viewing policy, rejects anonymous writes and keeps the sharing settings private. Restore **All Deployments** before reverting to an earlier build without these checks.

### Production storage

Valve runs on Vercel. The eight practice scores ship with the app in `app/practice.json` and `public/scores`. Google Cloud Storage holds all editable data. The private catalog at `music/catalog.json` tracks edits, pieces, parts, resources, recordings and setlists. The private file `permissions/readers.json` controls viewing. Page and cover images live under `music/<id>/`. Recordings upload directly to `audio/<piece-id>/` through owner-authorized resumable sessions. Playback and page requests go through Valve to enforce current permissions. This still uses Vercel hosting and data transfer.

Use a dedicated Google Workload Identity Federation pool. Enable the Cloud Storage, IAM and Security Token Service APIs. Use the team issuer `https://oidc.vercel.com/<team-slug>` with the default Google audience. Map `google.subject` to `assertion.sub` and `attribute.project_id` to `assertion.project_id`. Require the exact Vercel owner ID, project ID and `production` environment in the provider condition. Grant that project's principal set `roles/storage.objectUser` only on this bucket. The app exchanges a Vercel identity token for short-lived Google credentials. It needs no service account key.

Configure `VALVE_GCS_BUCKET` with the bucket name and `VALVE_GCP_PROVIDER` with `projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. Set `VALVE_STORAGE=google` in production only after verifying the catalog, reader settings and files. Missing metadata or an unavailable bucket stops reads. The app never falls back to an older library. Generation checks protect updates against concurrent saves.

For a **new, empty** library only, first initialize the catalog with `[]` and settings with `{"publicRead":false,"readers":[]}`. Never initialize or replace these files when restoring or migrating an existing library. Preserve all keys, compare byte counts and checksums, and verify the permissions file independently. Keep deployments from before a migration protected. Reverting the storage mode after new saves would hide those changes.

If a save is interrupted, leave the editor open and tap Save again. Valve reuses uploaded pages and recognizes a repeat of the same save. Independent changes, such as adding a part while marking a piece as played, can be combined. If both edits changed the same field or score, Valve keeps the draft open and protects the saved version. Copy any unsaved changes you want to keep before closing the editor to review the saved version.

## Local development

Use `VALVE_STORAGE=vercel` with a separate private development Vercel Blob store with no personal data. Place its `BLOB_READ_WRITE_TOKEN` and `VALVE_PRIVATE_PROJECT=enabled` in an untracked `.env.local`. For local reading, set `VALVE_PUBLIC_READ=enabled`. Use a separate development OAuth client, session secret and admin address to test editing on a trusted local origin that supports Secure cookies.

```sh
npm ci
npm run dev -- --hostname 127.0.0.1
npm run typecheck
npm test
npm run build
```

The browser processes PDFs locally with PDF.js and generates exports with pdf-lib. The browser assets and their license files are in `public/pdfjs`, with font files in `public/fonts`.

Audio conversion runs in a dedicated browser worker with the LAME encoder from wasm-media-encoders and the streaming FLAC decoder from @wasm-audio-decoders/flac. See [audio component notices](public/audio-notices.txt).
