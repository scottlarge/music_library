MUSIC LIBRARY — LOCAL WEBSITE
=============================

1. Extract the entire ZIP file to a folder on your computer.
2. Double-click index.html. Chrome, Edge or another modern browser will open it.
   No web server, npm install, database or internet connection is required to
   browse, filter and search your collection.

The site contains all 2,713 non-empty release rows from Music Library.xlsx,
including singles and EPs. Formats marked P are displayed; multi-format
releases appear once and match each applicable format. Duplicate rows are
preserved. A track count of zero is retained; blank counts say Tracks unknown.

BROWSING AND FILTERING
----------------------
Use the Formats dropdown to select multiple formats. By default all selected
formats must be present on the same release (e.g. Vinyl + Digital). Choose
"Any selected format" to see either format instead. Vinyl (any type) covers
all vinyl categories, while the individual vinyl options allow precise
filtering. Search and format filters apply to all browsing pages.

Select Artist carousel to browse one artist at a time. Use Previous/Next
artist, the artist dropdown, or the left/right arrow keys when focus is not
in a control. Scroll/swipe the artwork row or use the small arrows to browse
a selected artist's albums. On mobile, swipe left or right on the artist name
to change artist. Swiping the album row scrolls albums; at either end of
the row, another outward swipe changes artist. Use Collection to return
to grid/list view.

Select Random album to pick a release from the eligible collection. Use the
Formats dropdown to restrict selection (match all or any). Search, artist and
sort do not restrict random selection. The page picks an album on entry and
when filters change. Use Pick another album to draw a different release
when more than one is eligible. It will not immediately repeat the same
entry unless there is only one qualifying release.

UPDATING FROM GOOGLE SHEETS (RECOMMENDED)
----------------------------------------
The Google Sheet is only accessed when requested. Normal browsing still
uses index.html and albums.js directly, without a web server or internet.
The Google Sheet updater uses Node.js 18+ and a temporary server bound to
127.0.0.1 only. It starts for the update and exits after saving (or clicking
Close updater). No npm packages are required.

One-time Google OAuth setup:
1. At https://console.cloud.google.com/ create/select your own Cloud project.
2. In APIs & Services > Library enable the Google Sheets API.
3. In Google Auth Platform configure Branding and Audience. For a personal
   Google account, choose External and add your Google account as a test user.
   In Data Access add the Google Sheets read-only scope:
   https://www.googleapis.com/auth/spreadsheets.readonly
4. In Clients create an OAuth client of type Desktop app and download its
   JSON credentials. Do not share the credentials or publish them online.
5. Double-click Update Google Sheet.cmd in this folder. In the updater,
   select the downloaded Desktop OAuth client JSON and click Connect to Google.
   Sign into Google and approve the read-only permission.
   The OAuth client and refresh token are saved in your local user settings
   (Windows: %LOCALAPPDATA%\MusicLibrary). They are not embedded in the site
   or stored in the website folder. They are local files, not encrypted by
   the app; protect your Windows user account. If a testing-mode refresh
   token expires, click Connect to Google again.

Each time you update:
1. Double-click Update Google Sheet.cmd. On other desktop OSs, run
   node google-updater.mjs from the website folder.
2. Your Google Sheet is preselected. You can enter another private Google
   Sheets URL you have permission to read. Click Preview update.
3. Review new, changed, removed and linked releases, then select Save updated
   library. The updater saves albums.js in this folder; the previous file
   is retained as albums.js.backup. No covers or Google Sheets data are changed.
4. Refresh the original index.html page to see the updated collection.

The selected Google Sheet must contain a Music Library tab with the original
collection headers. An optional Drive Links tab and/or Google Drive column
is processed as in the Excel import. Google Sheets formulas are read as
evaluated values. For links, use full URL values rather than custom hyperlink
label text. You can disconnect the locally saved Google session in the updater,
and revoke the app's access from your Google Account if desired.

UPDATING THE COLLECTION FROM EXCEL (ALTERNATIVE)
-----------------------------------------------
1. Click Update library in the website and select your updated .xlsx file.
2. Review the preview of added, changed, removed and restored releases.
3. Click Save updated library and choose the folder containing the current
   index.html and albums.js. Chrome/Edge may ask for permission to write.
   The collection updates immediately. The file is saved for future visits.
   If direct saving is unavailable, choose Download albums.js and manually
   replace albums.js in the same folder, then refresh the website.

The import is entirely local and requires a modern browser with ZIP deflate
support. It reads the Music Library tab (artist, album, tracks and the original
format columns, marking owned formats with P). Blank footer rows are ignored.
Rows absent from the updated workbook are removed from the displayed library;
the cover files are never deleted. Matching artist/title pairs retain their
IDs and artwork even when the spreadsheet is sorted. Changed titles/artists
are treated as new releases. A previously removed release that is added back
can reuse its original ID. Run the cover downloader for any new releases.

GOOGLE DRIVE LINKS
------------------
Export your Google Drive album folders to a sheet named Drive Links with
the headers Artist, Album, Google Drive. Download it as an .xlsx workbook
from Google Sheets. In Excel, copy that tab into your main Music Library.xlsx
workbook and keep the name Drive Links. Save the workbook, then use Update
library on the website. The import matches artist and album names (ignoring
capitalisation and whitespace differences) and makes the Digital format
badge clickable for releases with a unique valid matching URL. It opens
Google Drive in a new tab. Ambiguous
matches are not guessed. For manual corrections, add a Google Drive column
to the Music Library tab and paste the HTTPS Drive URL there; this overrides
the matching Drive Links tab record. Existing links are retained when the
workbook has neither links source. Neither the spreadsheet import nor the
website changes Google Drive sharing permissions. Opening a Drive link
requires internet access and your existing Google account permissions.

UPDATING THE WEBSITE SOFTWARE
-----------------------------
Extract over your existing folder, replacing the application files, but
keep your existing albums.js if you have already updated your collection.
Always keep your covers/ images and cover-download-status.json. Refresh the
browser after updating.

ALBUM ARTWORK
-------------
The workbook does not contain any cover images. To populate them, use the
included optional downloader (Node.js 18 or newer, no npm packages required).
Internet access is needed for downloading only. The downloader queries
MusicBrainz with each album title and artist and uses the Cover Art Archive
to download available cover thumbnails into the local covers folder.

On Windows, open PowerShell in the extracted music-library folder:

  node download-covers.mjs --limit 20

This attempts the first 20 missing releases so you can review the results.
For the entire collection, run:

  node download-covers.mjs

It respects a conservative API request cadence. A full collection could take
hours, depending on the remote services, and some titles may have no exact
match or artwork. Ctrl+C stops the process; rerun it to resume. Already
downloaded covers are skipped. Temporary errors are retried on subsequent
runs; to retry records without a match or cover, use --retry-missing.
You can also restrict downloads to a particular artist:

  node download-covers.mjs --artist "Nirvana"

The downloader does not upload the spreadsheet, but it sends the artist and
album title of each attempted entry to the external metadata service. Album
cover editions may differ from your own pressing. The website and saved
artwork work offline after download. Refresh the page to show new covers.

To add or correct a cover manually, locate the release's ID in albums.js
(search for the title and artist). Save its JPEG as covers/ID.jpg (for example,
covers/0002.jpg). Existing images are not overwritten by the downloader.
cover-download-status.json is generated when downloads run and lists matches,
missing art and errors; it is not needed to browse the website.

Artwork source: MusicBrainz (https://musicbrainz.org/) and Cover Art Archive
(https://coverartarchive.org/). Images are for personal viewing; artwork
rights remain with their respective holders.
