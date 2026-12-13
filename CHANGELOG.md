# Changelog

Every release of ResearchScout, newest first.

Generated from `apps/web/src/data/releases.ts` by `node scripts/changelog.mjs` in
`apps/web`. Edit that file, not this one; the web tests fail when they differ.

## 0.31.2 - 12 December 2026

**A night arXiv is down no longer costs a day**

- When the nightly fetch of new papers fails because arXiv is not answering, the site can now try again later the same day and process what it finds straight away, where before it waited for the next night. This is off until the operator names the times.
- When arXiv refuses a request, the run history now keeps what arXiv said, so an outage for everyone can be told from a block on this site without guesswork.

## 0.31.1 - 10 December 2026

**Quicker searches**

- A search for one broad word, such as "learning" or "model", no longer makes the database read most of its papers to answer. It ranks the newest few hundred matches, so these searches lean a little further toward recent papers. A longer search returns exactly what it did before.
- Coming back to a search, changing a filter under it, or clicking a results link the site had already fetched ahead of you no longer repeats the slowest step of the search.
- The server keeps more database connections ready, so a page that asks for several things at once does not wait for new ones to open.
- Every search now reports how long each of its parts took, so a slow one can be traced to the part that was slow.

## 0.31.0 - 9 December 2026

**The site times itself**

- The About page now shows how long pages really take to load, measured in readers' own browsers: per kind of page, for a full load and for a move inside the site, with the typical time and the slow tail.
- Only the kind of page and the milliseconds are recorded, and only when you are signed in - never which paper you opened or what you searched for. The privacy page says exactly what is kept and for how long.
- When a page is slow, the numbers now say where the time went: the server starting up, the trip between the site and its data, or the data itself.
- The site can keep its own server awake between visits, so the first page after a quiet hour does not start from cold. This is off until the operator switches it on.

## 0.30.1 - 9 December 2026

**Faster to load**

- Your browser keeps the site's scripts, styles and fonts between visits. Before, it asked the server about every one of them again on each page
- A page needs 9 script files before it can be used, down from 22, and finds them in fewer steps
- The first page after the site has sat idle starts sooner: the server reads about a fifth less code before it can answer, and no longer sets up error reporting until there is an error
- A visitor who has not signed in is no longer told the status endpoint is unreachable

## 0.30.0 - 8 December 2026

**A profile worth opening**

- The ten crew avatars are redrawn as filled characters, each with its own colours and outline, so they can be told apart at the size the header shows them
- A picked avatar is in the header and on the page with the click; the choice you already made carries over to the new drawings
- The profile opens on an overview: what is on your reading list, how many papers you opened, your highlights and your interests, with the papers you opened last and your recent searches
- The page is four tabs - Overview, Interests, Appearance, Account - and the tab is part of the address, so each can be linked to
- Theme, accent, text size, density and motion can be set on the profile as well as in Settings; a change in one shows in the other
- The header menu says who is signed in, picture and name
- The avatar grid is one stop for the Tab key: the arrow keys move through it and Enter chooses
- Deleting the account sits in a card of its own, apart from the everyday settings

## 0.29.0 - 6 December 2026

**One way to pick a paper**

- A paper's name opens its page; a press anywhere else on its row or card opens the preview - in every list, in every layout, on every screen
- Where there is no pane beside the list (Preview turned off, or a narrower window) the preview slides in as a panel from the right; on a phone it is the sheet from the bottom
- The preview pane has a bar of its own: where you are in the list, previous, next and close
- With a paper selected, s saves it, e dismisses it and o opens it in full; dismissing moves straight on to the next paper
- Previews appear sooner: resting the pointer on a row fetches it, and moving with j and k fetches the one after
- The window and the order of the feed are two small menus beside its heading, one press each
- The filters in use sit on the toolbar's own line, so the first paper is higher on the page

## 0.28.0 - 6 December 2026

**Scout beside the page**

- A conversation with Scout can be docked: one press moves it into a panel at the right edge that stays open while you browse, with its own box for follow-ups
- The page makes room for the panel instead of hiding under it: the side rail folds to icons, and on a narrower window the preview pane steps aside until Scout is undocked
- Ask Scout about this, on a paper or in the preview, opens Scout with that paper already pinned
- On a phone or a narrow window Scout opens as a sheet over the page; the bottom bar's Scout button raises it
- Docking is remembered on the device, and a page that opens docked leaves the keyboard with the list
- Every page is lighter again: the conversation's code and styles load the first time a conversation is shown
- Headings inside an answer now sit one level under Scout's own, so a screen reader hears an outline with no gaps

## 0.27.0 - 5 December 2026

**ResearchScout on a phone**

- A phone gets a bar along the bottom: Feed, For you, Scout, Reading list, and More for everything else
- Rows are shorter on a phone - the title, who wrote it, one line of what it is about - so a screen holds about twice the papers
- Tapping a title raises the paper in a sheet over the list: the abstract, Save, Read PDF and the way to its full page, and on the reading list its status, tags and note
- The sheet closes with a pull down, a tap outside, Close or Back, and the list is where you left it
- The header stays put when a panel or the drawer opens on a page that has been scrolled
- Every page is a little lighter: the styles for the preview pane now load with the pane instead of with every page

## 0.26.0 - 5 December 2026

**A feed that knows where you left off**

- The front page says how many papers arrived since your last visit and marks each one with a dot; the count opens just those
- Papers you have already opened step back: a quieter title and an Opened mark, in the feed, search and For you
- Moving through the list with the keyboard counts as opening, the same as pressing a title
- Settings has a switch for the Opened treatment, under Layout, for readers who would rather every row looked the same
- A new account gets a Set up your radar card above the feed: pick fields, add topics in your own words, try a layout, and For you has something to rank against
- For you links to the same card while it has no interests to go on

## 0.25.0 - 4 December 2026

**A paper page that knows your reading list**

- A saved paper shows its place in your reading list on its own page: To read, Reading or Done, your tags and your note, with the same editor
- Saving a paper on its page brings the card up at once; removing it takes the card away
- Cited by, References and Similar are full rows now, with authors, signal, field, keywords and a save button, behind one tab strip
- A long list of related papers shows its first six, with the rest one press away
- The way back to the feed is at the top of the page

## 0.24.1 - 4 December 2026

**For You rows fit beside the preview**

- On For You, the reason a paper was picked has its own line beside the preview pane, instead of crowding out the keywords and pushing Dismiss off the row

## 0.24.0 - 3 December 2026

**A reading list you can work through**

- Saved papers is now Reading list everywhere, with the feed’s list, cards and table views and the preview pane
- The whole list reads as three shelves: Reading, To read, and Done, which stays folded until you open it
- Each tab shows how many papers it holds
- One press on a row moves a paper between To read, Reading and Done, with Undo
- Tags and a note are edited in one dialog, shown on the row, and readable in the preview pane
- The table gets a Status column

## 0.23.0 - 3 December 2026

**Preview by default, a calmer home page**

- The preview pane is on by default on wide screens; the Preview button turns it off, and off is remembered
- The feed heading and the list, cards and table switch sit directly above the list
- Rows beside the preview pane are tighter: title, authors and one line of keywords
- The reading list on the home page is one line: what you are reading, how much is waiting, and the next paper
- Presets follow: Classic and Dense keep the preview, Editorial and Focus turn it off

## 0.22.1 - 3 December 2026

**Version numbering corrected**

- The release briefly shown as 1.0.0 is 0.22.0; the project stays on 0.x for now
- The new-release mark shows again for anyone who opened this page under the old number

## 0.22.0 - 3 December 2026

**Speed, layouts and versioning**

- Three feed views: list, cards and table
- A preview pane beside the list on wide screens
- Layout presets that follow your account
- Paper version tracking with revision history
- Named saved views
- Faster page loads across the site
- This page, and the version in the footer

## 0.21.0 - 20 October 2026

**Rolling retention and k-means topics**

- The index keeps a rolling window of papers instead of growing without end
- Topics are clustered with a method sized to the window, so their number tracks the field
- Fewer false alarms when arXiv throttles the pipeline

## 0.20.0 - 5 September 2026

**Richer trends**

- One chart style across topics and the frontier page
- Each trends page says how fresh its data is

## 0.19.0 - 4 September 2026

**For You, faster**

- The For You feed renders several times faster
- Choose a 7, 30 or 90 day window
- A line saying what the feed is tuned by: interests, saved papers and reads

## 0.18.0 - 3 September 2026

**Digests, enhanced**

- The archive splits into weekly digests and daily reports
- Each paper in an issue says why it ranked, and can be saved from the issue
- A For You section at the end of a fresh weekly issue
- Math renders in issue prose

## 0.17.0 - 30 August 2026

**What Scout read**

- Every AI answer says how many papers it read, how many it cited, and how long it took
- A deep ask shows the sub-questions it was split into
- An answer interrupted by an error keeps what was already written
- A notice when the day’s AI quota is spent; fast answers keep working

## 0.16.0 - 29 August 2026

**Library, search and the frontier**

- A search page with matched terms and filters
- The reading list becomes a library: status, tags, notes, and BibTeX or CSV export
- Related papers on every paper page: references, citing papers and similar work
- Scout remembers the conversation, and can be pinned to one paper
- The frontier page: state of the art over time for the headline benchmarks
- An Atom feed of new issues

## 0.15.0 - 27 August 2026

**Accounts kept apart**

- Each account has its own profile, reading list and history
- Scout conversations no longer carry over between accounts on a shared browser

## 0.14.0 - 23 August 2026

**Editorial reading**

- A serif for titles, abstracts and issues
- One signal meter on every list, read relative to the list it is in
- Topic pages with sparklines and trend badges
- Sortable model and benchmark tables that show their scale

## 0.13.0 - 23 August 2026

**Members only, and steadier under quota**

- The site is open to members with an entry code
- Digests and topics still publish when the AI quota runs out
- Keywords for papers that arrived without them

## 0.12.0 - 20 August 2026

**A hosted backend**

- The backend runs on a hosted service instead of one machine
- The daily pipeline follows arXiv’s own schedule, so new papers land the morning they are announced
- A status section on the about page

## 0.11.0 - 8 August 2026

**One shared interface**

- Every list of papers looks and behaves the same
- When something fails to load, the page says what and offers a retry
- A skip link, one heading per page, and other accessibility repairs

## 0.10.0 - 8 August 2026

**Phone, settings and motion**

- A phone layout, and the site installs as an app
- Settings: accent, text size, density, motion and feed defaults
- Avatars
- Page transitions and small animations, all of which respect reduced motion

## 0.9.0 - 6 August 2026

**Models, benchmarks and a steadier pipeline**

- A catalogue of AI models and benchmarks, linked to the papers behind them
- The index narrows to computing, statistics and mathematics
- Scout conversations survive a reload

## 0.8.0 - 4 August 2026

**Accounts and one field for everything**

- Sign in, with terms, a privacy notice, a data export and account deletion
- One field in the header searches papers and asks Scout
- A side rail for navigation and a built-in reader

## 0.7.0 - 1 August 2026

**Scout**

- The chat becomes Scout, with results shown as cards
- Slash commands, keyword suggestions as you type, and a stop button
- An about page listing every data source and its licence

## 0.6.0 - 31 July 2026

**Instant answers and web import**

- Fast answers assembled from the papers themselves, with no model call
- Search the web for a paper the index lacks and import it
- Keywords on every paper

## 0.5.0 - 31 July 2026

**Streaming ingestion**

- New papers are categorized and given keywords as they arrive
- A daily report with five papers to read

## 0.4.0 - 29 July 2026

**Better retrieval, more signals**

- Answers quote the passage they rest on, from the full text where it is available
- Discussion and adoption signals beside citations
- Topics keep their identity from week to week and show whether they are rising
- For You explains each suggestion

## 0.3.0 - 28 July 2026

**Filters, math and a reader**

- Filter by field, technique, date, author, venue and citations; every filter is a link
- Math in titles and abstracts is typeset
- Read the PDF without leaving the site

## 0.2.0 - 26 July 2026

**Signals, topics and For You**

- Papers ranked by momentum across several signals, not citations alone
- Emerging topics clustered from recent papers
- A For You feed built from your interests

## 0.1.0 - 12 July 2026

**First release**

- A feed of new arXiv papers
- Search, and answers that cite the papers they draw on
- Saved papers and a weekly digest
