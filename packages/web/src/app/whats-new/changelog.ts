// Changelog shown on the /whats-new page — newest version first.
//
// MAINTENANCE (see CLAUDE.md "What's new / changelog"): add one entry here in the SAME commit as
// every APP_VERSION bump, derived from that commit's message, BEFORE committing & pushing. Keep it
// user-facing and one entry per version. Dates are the commit date (UTC, YYYY-MM-DD).
// LENGTH (soft guideline, SKILLY_SPEC.md §23): aim for 2–3 sentences (≈ 350 characters) — what
// changed, in plain language, plus any action the user must take; a breaking change may run longer.
// The update notice scrolls long entries rather than truncating them, but that is a safety net,
// not a licence to write paragraphs.
export interface ChangelogEntry {
  version: string;
  date: string; // YYYY-MM-DD
  summary: string;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "3.0.5",
    date: "2026-12-03",
    summary:
      "skilly now reads tar bundles with a newer version of its tar library, which fixes four reported problems in the old one. The upload check is also stricter: a tar bundle is refused if tar programs could disagree on what it holds, or if it hides data after its end. An older bundle like that is no longer offered as a download; installing the skill still works.",
  },
  {
    version: "3.0.4",
    date: "2026-12-01",
    summary:
      "The bundle check at upload is stricter: a file name that starts with / or a drive like C:, a tar entry of an unknown type, and a zip entry stored under two different names are now refused too. An older bundle that holds one is no longer offered as a download; installing the skill still works.",
  },
  {
    version: "3.0.3",
    date: "2026-12-01",
    summary:
      "An uploaded bundle is now refused if the archive holds a symbolic link, a hard link, a special file or a file name containing \"..\". skilly could not check these, but they came back out when someone downloaded and unpacked the bundle. If an older bundle holds one, its download is refused with a note; installing the skill still works. This closes a reported security issue.",
  },
  {
    version: "3.0.2",
    date: "2026-12-01",
    summary:
      "SKILL.md frontmatter is now read the way YAML reads it: multi-line descriptions (| and > blocks or wrapped lines) arrive whole, keys nested under metadata no longer stand in for name, description or version, and a byte-order mark no longer hides the fields in a repository import. A ' #' in an unquoted value now starts a comment, so quote such values. Published versions are unaffected.",
  },
  {
    version: "3.0.1",
    date: "2026-12-01",
    summary:
      "A skill's version and slug are now checked when you propose or publish: a version that isn't valid semver (like 1.2.3), or a new skill's slug outside lowercase letters, digits and hyphens, is refused with a message that says why. Downloaded bundles and files always get a safe file name, which closes a reported security issue.",
  },
  {
    version: "3.0.0",
    date: "2026-12-01",
    summary:
      "MCP clients now need a platform administrator's approval. Nothing registers itself any more, and the old registration endpoint is retired. Claude Code, VS Code, Cursor and Claude are approved out of the box; Cursor and Claude now take a client ID, shown on the MCP server page. Admins: review older registrations on the MCP server card in Administration. If your client asks you to sign in and is refused, add the server again from the MCP server page. Quick start gains a step on working with skilly from your agent.",
  },
  {
    version: "2.69.0",
    date: "2026-11-30",
    summary:
      "Platform admins get a read-only activity overview for each account, opened from a person's hover card or the new User overview card on Administration, with a JSON export. It never shows the text of direct messages or anything you hide on Profile, and each opening is recorded in the audit log. Your Profile page now says so.",
  },
  {
    version: "2.68.0",
    date: "2026-11-20",
    summary:
      "Platform admins can now set the limits for trying a skill: messages per person per day and per minute, messages per conversation, and characters per message and per conversation. The new Try limits row on the AI integration card shows a worst-case token estimate as you type. The Try panel now always shows how many messages you have left today.",
  },
  {
    version: "2.67.0",
    date: "2026-11-20",
    summary:
      "Platform admins now manage namespaces in one place: the Namespaces card on Platform administration. Each namespace there gains its review target, with open, unassigned and overdue counts, and its own policy rules. Namespace administration is no longer in a platform admin's sidebar, and its old link opens that card. Namespace admins see no change.",
  },
  {
    version: "2.66.1",
    date: "2026-11-19",
    summary:
      "Connecting an MCP client (Open WebUI, Claude Code, Cursor and others) no longer fails when a proxy in front of skilly sets its own Content-Security-Policy. After Approve or Decline, skilly now shows a short \"Returning you to…\" page that sends you on, and a problem with the request shows a readable page instead of raw JSON.",
  },
  {
    version: "2.66.0",
    date: "2026-11-19",
    summary:
      "The MCP server page now has working setup for Claude Code, Claude Desktop / claude.ai, VS Code and Cursor. A new toggle picks whether skilly is available in every project or just this one. The old Claude Desktop / VS Code snippet worked in neither app: Claude Desktop now gets connector steps and VS Code the right configuration, so re-copy it if you used it.",
  },
  {
    version: "2.65.0",
    date: "2026-11-19",
    summary:
      "Reviewers can now move a new-skill proposal to another namespace. Open Edit on the proposal, pick a namespace (global or one you belong to), and click Move. That namespace's reviewers take it over and the proposer is told. If you review both namespaces, you can move and accept in one step.",
  },
  {
    version: "2.64.0",
    date: "2026-11-18",
    summary:
      "Every skill version is now signed by skilly. Use Verify files on a skill's page or on Installed skills to check an installed folder or a downloaded bundle in your browser, or use the new Verify page to check a whole skills-lock.json. Operators: add SKILLY_SIGNING_KEY to deploy/.env before upgrading (see .env.example); the worker won't start without it.",
  },
  {
    version: "2.63.0",
    date: "2026-11-18",
    summary:
      "Platform admins can now delete a namespace from the Namespaces card on the Platform administration page. Its live skills must be moved out or archived and its open proposals decided first; the delete then removes its archived skills, role mappings, shares, marketplace and policy rules, and tells its admins. The slug can be reused about a minute later.",
  },
  {
    version: "2.62.0",
    date: "2026-11-18",
    summary:
      "The admin pages now sit together in a collapsible Administration group at the bottom of the sidebar: Platform administration (formerly Administration), Namespace administration, Audit log, System log, Monitoring, Feature ideas and Search gaps. It opens by itself on those pages, remembers whether you left it open, and shows their waiting counts while closed.",
  },
  {
    version: "2.61.0",
    date: "2026-11-18",
    summary:
      "When you propose a new version of a skill you can now pick another namespace to move it there. The current namespace's reviewers approve first, then the new namespace's reviewers accept, and the skill moves with all its versions, installs and history. Existing installs and links keep working through the old address.",
  },
  {
    version: "2.60.3",
    date: "2026-11-16",
    summary:
      "On the leaderboard, the Reach out and Follow buttons are the same height as Skills and Requests again; since 2.60.2 they stood slightly shorter.",
  },
  {
    version: "2.60.2",
    date: "2026-11-13",
    summary:
      "On the leaderboard, Skills, Requests, Reach out and Follow now line up on every row, whether a row says Follow or Unfollow; your own row keeps its two buttons in the same place too. On a phone, the line \"5 skills installed · 0 skills adopted\" now starts under the person's name instead of at the edge of the row.",
  },
  {
    version: "2.60.1",
    date: "2026-11-13",
    summary:
      "The browser tab and link previews now title the app \"skilly - agent skills registry\", with a plain hyphen instead of an em dash.",
  },
  {
    version: "2.60.0",
    date: "2026-11-13",
    summary:
      "Skills that arrive through a plugin marketplace no longer count on the leaderboard, in Popular in your department or in Skills you might like; installing a skill on its own counts it. Past marketplace deliveries were recounted, so some leaderboard numbers drop. Install counts on catalog cards are unchanged.",
  },
  {
    version: "2.59.5",
    date: "2026-11-13",
    summary:
      "The MCP server page opens again: it moved to /mcp-server, because /mcp is the server endpoint itself and only ever showed an error in the browser. Opening the server URL in a browser now takes you to the page. Your MCP clients keep the same URL and need no changes.",
  },
  {
    version: "2.59.4",
    date: "2026-11-13",
    summary:
      "Your avatar in the sidebar now always shows the same level ring as your avatar on the page you are on. Before, it kept the level from when you opened skilly, so after earning badges the two rings could disagree. It now also moves up the moment a badge toast appears.",
  },
  {
    version: "2.59.3",
    date: "2026-11-13",
    summary:
      "Leaderboard on phones, tablets and narrow windows: each row now gives the name its own line with room to show, the stats two rows below it, and the buttons one row of single-line labels. Rows stay the same height.",
  },
  {
    version: "2.59.2",
    date: "2026-11-13",
    summary:
      "Leaderboard: the board now opens on Installed, the skills each person has installed themselves, and that is the first sort button. Installs received, which counts other people's installs of the skills you maintain, is the second. Each row's line of stats now starts with skills installed.",
  },
  {
    version: "2.59.1",
    date: "2026-11-13",
    summary:
      "Leaderboard layout: the board is wider, names have room to show in full, and every row is the same height. Rows show up to four leader badges plus a +N count, the number under each row reads Installs again, and the Collections button is gone from rows.",
  },
  {
    version: "2.59.0",
    date: "2026-11-13",
    summary:
      "Leaderboard: a new Skills installed number counts the skills you have installed yourself, one per skill, with its own Installed sort. The figure that used to read Installs is now called Installs received, because it counts other people's installs of the skills you maintain, never your own.",
  },
  {
    version: "2.58.1",
    date: "2026-11-13",
    summary:
      "Leaderboard fix: an install now counts when someone's first use of your skill was a download or a read through the MCP connector, not only a git install. Those were recorded but never shown, so some maintainers will see their installs go up. The page also says plainly that an install credits the skill's maintainers, not the person installing.",
  },
  {
    version: "2.58.0",
    date: "2026-11-12",
    summary:
      "AION can now keep your skills in sync automatically: it signs in with your Microsoft account and installs, updates and removes every skill you can see in the catalog, with no install command to copy. Skills AION installed show under Installed skills with the client “AION”. Administrators switch this on per registry (see docs/agent-sync-api.md); it is off by default.",
  },
  {
    version: "2.57.1",
    date: "2026-11-12",
    summary:
      "Fixed: the Overview’s “Skills visible to you”, “Hosted” and “External” tiles stopped at 60 once you could see more than 60 skills. They now show your real totals — the same numbers as the Source chips in the catalog. “Recently published” now lists the six skills with the newest versions; it used to show the most-installed ones.",
  },
  {
    version: "2.57.0",
    date: "2026-11-11",
    summary:
      "Platform admins can now set how many times a day one person may use Draft with AI: Administration → AI integration → Draft limit (1–1000, default 50, shared by the propose form and the repository import). A change applies to the next draft. Also, the sidebar item “Propose a skill” is now “Propose skills”; the page and its buttons are unchanged.",
  },
  {
    version: "2.56.1",
    date: "2026-11-10",
    summary:
      "Fixed: skills that live in a dot-folder of a repository (.github/…, .claude/skills/…, .agents/skills/…) can now be drafted, proposed and imported — before, the folder was refused with “skill folder segments must start alphanumeric”. When importing a repository, a folder skilly still can’t use (a space or a character like + or @ in its path) is now shown as “Can’t import” in the list instead of failing later.",
  },
  {
    version: "2.56.0",
    date: "2026-11-09",
    summary:
      "Usage insights: maintainers can now see how often a skill is used in Claude Code, not only installed. Once a platform admin turns it on, every marketplace plugin carries a small reporting hook; tick “Share usage” when adding a marketplace (or on My marketplaces) and paste the key into your Claude Code settings. Uses appear as a third metric on the Usage dashboard, per skill, version and day — never per person.",
  },
  {
    version: "2.55.1",
    date: "2026-11-06",
    summary:
      "Security fixes: a category name made of a very long run of hyphens can no longer slow the server down while its slug is worked out, and the worker's query-string library is updated to a release that fixes a crash on crafted input. Nothing changes in how skilly looks or behaves.",
  },
  {
    version: "2.55.0",
    date: "2026-11-06",
    summary:
      "Hover cards now show how often a person visits (once a day, week or month, or in a blue moon), and people in their first month get a New user row and a propeller beanie on their picture. Visits appear after a week of history. Hide them under Directory details on your profile; platform admins have a Visits & new users switch.",
  },
  {
    version: "2.54.0",
    date: "2026-11-06",
    summary:
      "The home page has a new “Popular in your department” row: skills that at least two people in your Entra department adopted in the last 90 days, with a count but never names. Skills you already have are left out. Hiding your directory details on your profile also keeps your installs out of it, and platform admins can switch the row off on Administration.",
  },
  {
    version: "2.53.0",
    date: "2026-11-03",
    summary:
      "Reviewers can now assign a proposal to one reviewer, and Start review claims it for you. Namespace admins can set a review target in business days on the Namespaces page; proposals then show a due date, and skilly reminds the reviewer when one is overdue, escalates once, and nudges proposers who haven't made requested changes.",
  },
  {
    version: "2.52.2",
    date: "2026-10-30",
    summary:
      "On a phone, the repository import's Previous and Next buttons now sit together on the bottom row of each step, with Remove from proposal above them. On the last step, Previous sits beside Submit for review.",
  },
  {
    version: "2.52.1",
    date: "2026-10-30",
    summary:
      "Links in the repository import now open in a new tab, so you no longer lose your import by following one. That covers the link to a skill that's already in skilly and the proposal and skill links after you submit.",
  },
  {
    version: "2.52.0",
    date: "2026-10-30",
    summary:
      "Each step of the repository import now has its own Draft with AI button. Draft just the skills that need it, retry one that failed, or draft one again; it asks first before replacing text you typed, and Undo puts back what was there. Every click counts as one of your 50 drafts a day.",
  },
  {
    version: "2.51.0",
    date: "2026-10-30",
    summary:
      "Propose a skill now has three tabs: I have a skill, I have a repo and I want a skill. I have a repo is the repository import, now on the same page, and switching tabs keeps what you've typed in each one. Old /propose/import links still work and open the new tab.",
  },
  {
    version: "2.50.0",
    date: "2026-10-29",
    summary:
      "Import a whole repository: point at a git repo full of skills, tick the ones you want, review each one in a short wizard (optionally pre-filled by AI) and propose them all in one go. Each skill becomes its own proposal, and reviewers get one notification for the import. Start from Propose a skill → Import a whole repository.",
  },
  {
    version: "2.49.0",
    date: "2026-10-29",
    summary:
      "Maintainers, namespace admins and platform admins now see an \"update available\" pill on an external skill's catalog card and row when its upstream has a newer release or its pinned branch has moved, and \"update proposed\" once someone has proposed it. A new Updates available filter in the catalog lists just those skills.",
  },
  {
    version: "2.48.0",
    date: "2026-10-28",
    summary:
      "Maintainers of an external skill now hear when its upstream repository or registry publishes a newer stable release that changes the skill's files, and can propose the update from a pre-filled form or skip that release. A moved branch's drift alert gets the same button; admins can switch the checks off under Upstream releases.",
  },
  {
    version: "2.47.2",
    date: "2026-10-28",
    summary:
      "Share on a skill's page now copies the whole link, host included, instead of just the /skills/… path, so it works when pasted into Teams, Slack or Outlook. Those shared links also show their preview card image again.",
  },
  {
    version: "2.47.1",
    date: "2026-10-28",
    summary:
      "The Quality card on a skill page now starts collapsed, with the score shown in its header and the Draft improvements and Re-assess buttons still to hand. Expand it once and your browser keeps it open on every skill page; links from a low-quality notification open it just for that visit.",
  },
  {
    version: "2.47.0",
    date: "2026-10-28",
    summary:
      "Draft improvements no longer sends the same files every time on a skill with more than 25 flagged files: SKILL.md always goes, error files come first, and the remaining slots are picked at random, so repeated drafts work through the rest. Files left out are marked \"not picked this time\".",
  },
  {
    version: "2.46.2",
    date: "2026-10-27",
    summary:
      "The Behind latest chip on Installed skills now flips the list and the page address in the same instant, so switching it off no longer waits on the server (or gets stuck when the server is busy).",
  },
  {
    version: "2.46.1",
    date: "2026-10-27",
    summary:
      "Esc now closes a dialog even after the control you just clicked went disabled — Start over in the Try panel, for one, used to leave Esc dead until you clicked back inside. Start over also puts the cursor straight back in the message box.",
  },
  {
    version: "2.46.0",
    date: "2026-10-27",
    summary:
      "Search gaps: platform admins can see what people search for and don't find, with no one's identity attached, and turn each search into a synonym or a skill request posted by Platform. When the AI integration is working, it drafts a suggestion for each. It's off by default: turn it on in Administration → Search, then review on the new Search gaps page.",
  },
  {
    version: "2.45.0",
    date: "2026-10-27",
    summary:
      "Coming soon now re-sorts live: your upvote moves an item at once, and other people's votes show up within about 15 seconds while the list is open. Each item also shows who upvoted it, and you can open the full list. Votes you cast before are shown too; to hide your picture, set \"Show me on feature ideas I upvote\" to Hidden on your Profile. Your votes still count.",
  },
  {
    version: "2.44.0",
    date: "2026-10-23",
    summary:
      "Platform admins can now allow an AI provider on the private network, such as a self-hosted Open WebUI on 10.x, with the new Allow private-network base URLs switch on the AI integration card (off by default). Flipping it re-tests the saved configuration, so the status updates at once. Loopback and link-local hosts still need the operator's AI_ALLOW_PRIVATE_BASE_URL=1, and background AI work now runs the same host check.",
  },
  {
    version: "2.43.0",
    date: "2026-10-23",
    summary:
      "Try a skill before you install it: a Try with AI button in the Install card opens a chat with the skill loaded, to see how it behaves. Platform admins turn it on with the new Try skills switch on the AI integration card (off by default), and it shows only while the integration is working. The messages you type are sent to the AI provider, and the conversation is kept only in your browser tab.",
  },
  {
    version: "2.42.0",
    date: "2026-10-22",
    summary:
      "Platform admins can now delete any feature idea from the Feature ideas page, whether it is pending, published, rejected or closed. Deleting removes the idea and its votes for good without telling the proposer, and an optional reason is kept in the audit log. To settle an item on Coming soon, close it instead.",
  },
  {
    version: "2.41.0",
    date: "2026-10-22",
    summary:
      "Every item on Coming soon is now a published feature idea that platform admins can edit and close, and their votes carried over. Every item is visible to everyone, and an item closes as Shipped, Duplicate or Won't do. The feature-ideas setting now only decides whether people other than platform admins can suggest; the list and voting are always on.",
  },
  {
    version: "2.40.0",
    date: "2026-10-22",
    summary:
      "Vote on what's next: upvote any entry in Coming soon on this page, or suggest a feature of your own. Platform admins review suggestions on a new Feature ideas page and publish the good ones into the list, which is ordered by votes. Two new badges, Bright Idea and Made It Real, reward an idea that gets published and one that ships.",
  },
  {
    version: "2.39.7",
    date: "2026-10-22",
    summary:
      "The Coming soon list on this page now previews one more planned feature: voting on what's next. You'll be able to upvote the features listed here and suggest your own, which platform admins review before opening them for voting. Plans can change.",
  },
  {
    version: "2.39.6",
    date: "2026-10-22",
    summary:
      "The Coming soon list on this page now previews nine planned features, including skill test runs, alerts for newer upstream releases, a try-before-you-install chat, review assignments and bulk import from a repository. Plans can change.",
  },
  {
    version: "2.39.5",
    date: "2026-10-21",
    summary:
      "Faster pages, continued: a skill page now loads its quality, AI-draft and hype details at the same time instead of one after another, badge awards reuse the cached platform settings, and filtering the Installed skills list as you type keeps the page responsive. Nothing changes in how Skilly looks or works.",
  },
  {
    version: "2.39.4",
    date: "2026-10-21",
    summary:
      "Faster pages: skill pages need far fewer database round trips, common settings are no longer re-read several times per request, every page downloads less code up front, and typing in the search box no longer asks the server for anything. Performance monitoring now also splits page response time into waiting (such as the sign-in redirect) and server time. Nothing changes in how Skilly looks or works.",
  },
  {
    version: "2.39.3",
    date: "2026-10-21",
    summary:
      "Under the hood: the automated browser tests now run several tests at once on a single test environment, instead of splitting the suite across separate environments that each needed their own memory. Tests that could interfere with each other still run one at a time. Nothing changes in how Skilly looks or works.",
  },
  {
    version: "2.39.2",
    date: "2026-10-20",
    summary:
      "Under the hood: Skilly is now built with Turbopack, the newer Next.js bundler, for production, for development and for the automated browser tests. Nothing changes in how Skilly looks or works. Production builds finish faster, and the browser-test server needs far less memory, so long test runs should no longer slow down or crash partway through.",
  },
  {
    version: "2.39.1",
    date: "2026-10-20",
    summary:
      "The notification type filters on the Notifications page now fold away behind a Type row, collapsed by default, so your inbox starts right at the top. Expand it to pick types; your browser remembers whether you left it open. If you collapse it while types are selected, it shows how many are selected with a clear button.",
  },
  {
    version: "2.39.0",
    date: "2026-10-20",
    summary:
      "Five new achievements: Hype Squad for your first hype, Word of Mouth for your first share link, Glow Up for giving a skill an icon, Robot Sidekick for your first AI draft, and Fresh Coat for bringing an install up to date. If you've already done one, it's in your hall. A locked badge whose feature is switched off here now says so instead of explaining how to earn it.",
  },
  {
    version: "2.38.0",
    date: "2026-10-19",
    summary:
      "Hype: spend up to 3 hypes a week on new, little-installed skills to push them up the new Hyped skills tab of the Leaderboard — early hypes count for more. The top 5 get a 🔥 Hyped pill, a section above Featured on the Overview, and their maintainers are told. Platform admins tune it in the new Hype card.",
  },
  {
    version: "2.37.0",
    date: "2026-10-16",
    summary:
      "The rest of the October 2026 OWASP review ships. Reviews now wait for a complete security scan — hosted uploads are anti-virus scanned too, a pointer skill is pinned to the exact commit it was reviewed at, and a mirror that fails the scan is quarantined until an admin releases it. Restricted skills answer “not found” everywhere, including the git gateway. Operators: add S3_ACCESS_KEY and S3_SECRET_KEY to .env (the MinIO console now binds to localhost) and move to the Node 22 images before the next compose up.",
  },
  {
    version: "2.36.1",
    date: "2026-10-16",
    summary:
      "Security fixes from the October 2026 OWASP review. A new-version proposal, direct publish or MCP proposal can now target only a skill you can see — a restricted skill outside your namespaces answers as if it didn’t exist, so its files can no longer be pulled into a proposal through Keep current files. Bundle file names with control characters, backslashes or a leading slash are rejected at upload and refused again when the serving repo is built, closing an archive-name injection into served skills.",
  },
  {
    version: "2.36.0",
    date: "2026-10-15",
    summary:
      "Installed skills is tidier: when you have several installs of the same skill — different versions, or the same one twice — they now share one card. The collapsed card shows how many there are, which versions, whether any is behind, and when you last installed; click it to see and manage each install.",
  },
  {
    version: "2.35.0",
    date: "2026-10-15",
    summary:
      "Installing a skill you already have now asks first: go to it in Installed skills, override it (the old install is removed and its URL stops working), or install anyway. On Installed skills, “show install URL” brings back the command of anything installed from now on, and a new toggle sorts the list A–Z or by most recently installed — your choice is remembered.",
  },
  {
    version: "2.34.0",
    date: "2026-10-14",
    summary:
      "Found a problem? Click the small bug icon at the bottom-right of the sidebar to report it. Describe what went wrong; your report is anonymous, and we attach only the page you were on and the app version. Bug reports don't count against the weekly feedback limit, and admins read them in Survey results under Bug reports.",
  },
  {
    version: "2.33.0",
    date: "2026-10-13",
    summary:
      "Installing skills no longer fails with \"error: 429\" when several people install at once or you update many skills. Git installs now have their own, much larger limits: a generous ceiling per network address plus a separate allowance for each installation. Health checks are never throttled. Operators: set TRUST_PROXY to the number of proxies in front of the worker.",
  },
  {
    version: "2.32.0",
    date: "2026-10-13",
    summary: "Proposing a skill whose slug is already in use in any namespace you can see now turns your proposal into a new version of that skill. If several namespaces use the slug, you pick which one. “Use a different slug” takes you back to a new skill, with everything you entered kept.",
  },
  {
    version: "2.31.0",
    date: "2026-10-13",
    summary:
      "When you draft a new version's quality improvements with AI, the \"What changed\" note is now a short plain-language summary written by the AI, not a list of files. A hint marks it as AI-written until you edit it. If the AI can't write one, you get the per-file list as before.",
  },
  {
    version: "2.30.0",
    date: "2026-10-13",
    summary:
      "Prefer fewer emails? On your Profile, set Email frequency to a daily or weekly digest: one summary of the unread updates about skills and people you follow, instead of an email per update. Direct messages, @mentions and review requests still arrive right away. Platform admins set the default, the send time and what goes into digests under Administration, Email notifications.",
  },
  {
    version: "2.29.0",
    date: "2026-10-13",
    summary:
      "You can now reply directly to a comment in a skill's Discussion, so a conversation stays in one thread, and you're notified when someone answers in a thread you're part of. Longer threads fold behind \"Show more replies\". When a moderator removes a comment that has replies, a placeholder keeps the replies in place.",
  },
  {
    version: "2.28.2",
    date: "2026-10-13",
    summary:
      "The Coming soon list on this page has a new upcoming feature: email digests. Soon you'll be able to get a daily or weekly summary of what you follow instead of one email per update.",
  },
  {
    version: "2.28.1",
    date: "2026-10-13",
    summary:
      "The Coming soon list on this page now shows its first upcoming feature: replies to comments. Soon you'll be able to reply directly to a comment in a skill's discussion, keep the conversation in one thread, and get notified when someone answers you.",
  },
  {
    version: "2.28.0",
    date: "2026-10-12",
    summary:
      "The What's new page can now show a greyed-out Coming soon list of features that are planned and specified but not available yet. It opens collapsed, shows only what applies to your role, and gives no dates. It's empty for now and appears when the first upcoming feature is announced.",
  },
  {
    version: "2.27.0",
    date: "2026-10-08",
    summary:
      "Policy rules: admins can write plain-language rules for their namespace (platform admins for every namespace), and the AI pre-review now checks each submission and published skill against them, citing the rule and the offending lines. New rules start in Shadow; an enforced rule's violation needs a reviewer's override, and members' direct publishes go to review.",
  },
  {
    version: "2.26.0",
    date: "2026-10-08",
    summary:
      "Optional AI pre-review of proposals: when a platform admin turns it on (Administration → AI integration → Pre-review proposals, off by default), the AI reads each submission's SKILL.md, scripts and references and lists prompt injection, overreaching tool permissions, unsafe shell, exposed secrets and description mismatches on the review page, with a severity. Reviewers can agree with or dismiss each finding. It is advice only and never blocks accept or publish.",
  },
  {
    version: "2.25.0",
    date: "2026-10-07",
    summary:
      "Platform admins can now tune AI timeouts under Administration → AI integration → Timeouts: how long skilly waits for the provider on each AI feature (10 s–15 min), and how long a whole Draft improvements run may last (5–120 min). Leave a field empty to keep its default.",
  },
  {
    version: "2.24.1",
    date: "2026-10-07",
    summary:
      "In the Draft improvements dialog, the \"Not drafted\" list under the drafted files now lines up with the rows above it instead of sitting flush against the panel edge.",
  },
  {
    version: "2.24.0",
    date: "2026-10-07",
    summary:
      "Skills can now be deprecated with a successor: a namespace or platform admin marks a skill \"deprecated, use X instead\" and it keeps installing while the catalog, its detail page, the Installed page and MCP results carry the marker. Watchers, maintainers and current installers are notified once, the Installed page offers one-click install of the successor, and the served SKILL.md on the default branch gains a deprecation hint so agents see it too (pinned versions stay byte-identical).",
  },
  {
    version: "2.23.1",
    date: "2026-10-07",
    summary:
      "Message previews in the header Messages menu now show mentions as readable text (@Name, #Skill) instead of raw codes. A skill you can't access shows as \"a restricted skill\" and its name is never revealed.",
  },
  {
    version: "2.23.0",
    date: "2026-10-07",
    summary:
      "Maintainers and platform admins can now have the AI draft fixes for a hosted skill's quality findings: review each file's change, keep what you want, and continue in the new-version propose form. Reviewers see a \"Drafted with\" badge. Admins can also rename \"AI\" for end users on the AI integration card.",
  },
  {
    version: "2.22.0",
    date: "2026-10-06",
    summary:
      "When the AI integration is on, the propose form has a Draft with AI button: it reads the skill’s SKILL.md and drafts the description, the usage quick-start and categories for you to edit. Your typed text is only replaced after you confirm, categories are added to yours (new ones are marked), and Undo puts everything back.",
  },
  {
    version: "2.21.2",
    date: "2026-10-06",
    summary:
      "The AI integration now works with reasoning models: the connection test and quality scoring give the model enough tokens to think and still answer, and a reply that runs out of budget says so plainly. An Open WebUI base URL ending in /api is now trimmed automatically.",
  },
  {
    version: "2.21.1",
    date: "2026-10-06",
    summary:
      "Fixed: saving an unchanged proposal from its review page no longer creates a new revision. The share list was being sent even when nobody touched it, so the \"nothing changed\" check never fired.",
  },
  {
    version: "2.21.0",
    date: "2026-10-06",
    summary:
      "Restricted skills can now be shared with other namespaces. Pick them under Share with namespaces when you propose a skill or a new version, or share and revoke from the skill page's new Shared with card. Members of those namespaces can find, install and discuss the skill, and see who shared it; review and management stay with the owning namespace.",
  },
  {
    version: "2.20.0",
    date: "2026-10-06",
    summary:
      "Every published version now gets a system-computed quality rating (the ⛨ badge beside the user rating on cards, rows and the skill page) from the SKILL.md authoring rules, blended with an AI assessment when the AI integration is on. The Quality card lists every finding with how to fix it; proposers and reviewers see the rules score before publish. Sort by \"Highest quality\", filter with the ★ 3+/4+/4.5+ chips, and maintainers are notified with the full findings when a version scores 2 stars or below (opt-out on your profile).",
  },
  {
    version: "2.19.0",
    date: "2026-10-06",
    summary:
      "A new achievement, Encore 🎤, is earned the first time you propose a new version of an existing skill — from the skill's page, over MCP, or by publishing one directly. It counts on submission, so it's yours even if the version isn't accepted. If you've done this before, it's already in your hall.",
  },
  {
    version: "2.18.0",
    date: "2026-10-06",
    summary:
      "Platform admins can connect skilly to an AI provider \u2014 Open WebUI or the Anthropic API \u2014 from the new AI integration card on the Administration page: pick the provider, paste the token, choose a model and test it. Saving runs the test first, the token is stored encrypted, and the card shows status and 30-day usage. No features use it yet; servers need AI_TOKEN_ENC_KEY set.",
  },
  {
    version: "2.17.0",
    date: "2026-10-05",
    summary:
      "Installed skills now show which version each install is actually running against the latest (\"installed v1.2.0 \u00b7 latest v1.4.0\"), with Behind and Withdrawn badges and a \"Behind latest\" filter \u2014 also on the admin System installs view. Agents get the same over MCP: list_installed_skills reports freshness and how to refresh. Installs made before this update read \"unknown\" until their next clone.",
  },
  {
    version: "2.16.1",
    date: "2026-10-05",
    summary:
      "A new Have your say link sits at the foot of the sidebar, next to powered by the community. It opens the anonymous feedback survey, or reopens one you've already started. Like Give feedback, it's hidden during the weekly cooldown.",
  },
  {
    version: "2.16.0",
    date: "2026-10-05",
    summary:
      "Skill collections: use Add to collection on any org-wide skill to group skills into a named list, like an onboarding pack, and share its link. Manage your collections from your profile, find others' through the header search, and earn the Mixtape badge for your first one.",
  },
  {
    version: "2.15.0",
    date: "2026-10-05",
    summary:
      "A new content check reads each skill's text the way an agent will: as instructions. It flags hidden characters, look-alike letters, instructions to ignore previous instructions or to hide things from the user, and steps that read credentials and send them out. Reviewers see the findings in a new Content risk section, high findings need the override, and a flagged direct publish now goes to review. Skill pages show the result, and existing skills are checked in the background.",
  },
  {
    version: "2.14.1",
    date: "2026-09-26",
    summary:
      "The feedback survey no longer leaves a large empty gap under \"Anything you’d change, fix or add?\" and under the feature picker, so the card is more compact and needs less scrolling.",
  },
  {
    version: "2.14.0",
    date: "2026-09-25",
    summary:
      "Give feedback whenever you like: Profile → Feedback now has a Give feedback now button, also in the account menu, that opens the anonymous survey right away and lets you pick which feature to talk about. You can use it once a week, even with random prompts switched off. Admins can tell self-initiated answers apart on Monitoring.",
  },
  {
    version: "2.13.0",
    date: "2026-09-25",
    summary:
      "Feedback surveys: now and then, at most once a month, skilly asks what you think of it and of a feature you just started using. The survey is anonymous, takes about a minute, and can be closed and answered later from the account menu. Turn it off under Profile → Feedback surveys; platform admins see the results on the Monitoring page.",
  },
  {
    version: "2.12.1",
    date: "2026-09-24",
    summary:
      "Catalog cards tidy-up: long descriptions now fade out gently at the bottom of the card instead of being cut through a line of text, and category chips always stay on a single line — a long chip such as business-analysis no longer wraps into two.",
  },
  {
    version: "2.12.0",
    date: "2026-09-24",
    summary:
      "Follow colleagues: a Follow button on the leaderboard, hover cards, achievement halls, skill maintainers and the marketplace directory tells you in-app when they publish a skill or version, post or fulfil a request, or earn a badge — only for skills you can see. Manage whom you follow, or stop people following you, under Profile → Following; the leaderboard gains a Followed ranking and two new badges.",
  },
  {
    version: "2.11.1",
    date: "2026-09-23",
    summary:
      "Monitoring: the “All routes” row in the routes table is now styled as a distinct totals row, so it no longer looks like it breaks a sorted column — it stays pinned on top while the routes below it sort by the column’s value.",
  },
  {
    version: "2.11.0",
    date: "2026-09-23",
    summary:
      "Search now understands words: the catalog, the header search and the MCP server match word forms (extracting finds extract), also search each skill’s SKILL.md instructions and categories, forgive typos in skill names, and show partial matches when nothing fits every word. Refine with “quotes”, -word and OR. Platform admins add synonyms and pick the search language in Administration → Search.",
  },
  {
    version: "2.10.0",
    date: "2026-09-23",
    summary:
      "Uploading an icon image now works: a picture that isn't square opens a crop window where you drag to position it and zoom in or out to choose the square that's used, and you can re-open it with Adjust crop. Images up to 10 MB are accepted. The icon controls, including Keep / Replace / Remove on a new version, now match the rest of the app in light and dark themes.",
  },
  {
    version: "2.9.0",
    date: "2026-09-17",
    summary:
      "Skills can now carry an optional icon — an uploaded image or an emoji — shown on the catalog card, the skill page, search results, mention chips, and the Installed page; skills without one keep showing the skilly logo. A bundle's own SKILL.md icon takes priority over an uploaded one. The Share button on a skill page now mints a signed link that unfurls that skill's own preview card in Teams, Slack and Outlook for 7 days; every other link keeps the plain skilly card.",
  },
  {
    version: "2.8.0",
    date: "2026-09-17",
    summary:
      "Real user monitoring now beacons on a backoff ladder instead of a fixed 10-second timer: an active tab reports every 17 seconds and an idle one gradually backs off to about four minutes, snapping back to 17 seconds on the next click, key press or page change. Platform admins tune the ladder as a comma-separated list of seconds in the Monitoring page header, next to the collect switch and sample rate. The collector also re-reads its settings on those ticks rather than on its own minute timer, so idle tabs make no periodic requests at all.",
  },
  {
    version: "2.7.1",
    date: "2026-09-17",
    summary:
      "Fixes real user monitoring collecting nothing in production: the browser beacon was rejected with a server error because the database role the app runs as was never granted access to the telemetry table's id sequence, so the Monitoring page stayed empty while users were active. A migration adds the grant; samples start landing as soon as it is applied, with no restart or user action needed.",
  },
  {
    version: "2.7.0",
    date: "2026-09-17",
    summary:
      "The sidebar link to the platform-admin telemetry page now reads Monitoring (same place under System log; the page itself is still titled Real user monitoring). The Currently online card \u2014 active-users trend, DAU/WAU/MAU, the online window and the user list \u2014 has moved from Administration to the top of that Monitoring page; it is no longer on Administration. Your remembered chart range, online window and open/closed choice carry over.",
  },
  {
    version: "2.6.1",
    date: "2026-09-16",
    summary:
      "The sample-rate dropdown on the Real user monitoring admin page now uses the same themed select as the Maximum upload size setting, so the two admin dropdowns look alike in both light and dark themes.",
  },
  {
    version: "2.6.0",
    date: "2026-09-16",
    summary:
      "Platform admins get a Real user monitoring page (sidebar, under System log) showing how skilly performs in people's browsers: page views, Web Vitals, route-transition and API latency, and client-side errors, per page, so slow pages and usability issues surface before anyone reports them. Collection is on by default and can be switched off or sampled from the top of that page; only route templates are recorded, never concrete paths.",
  },
  {
    version: "2.5.1",
    date: "2026-09-15",
    summary:
      "Connecting an MCP client now completes: approving on the consent screen was being blocked by the registry's own content-security policy, which stopped the browser handing the authorization code back to your client. The consent screen — and only that page — now permits the hand-back, to exactly the loopback and https addresses a client may register. No action needed beyond retrying any connection that silently failed.",
  },
  {
    version: "2.5.0",
    date: "2026-09-15",
    summary:
      "Connecting an MCP client is reliable again: the consent screen now hands its request to the server through the database instead of process memory, so approving no longer fails with “this consent request expired” when the submit lands on a different web replica. The authorization endpoint also now rejects a request parameter that is supplied more than once, per OAuth 2.1. No action needed — reconnect any client whose consent previously failed.",
  },
  {
    version: "2.4.0",
    date: "2026-09-15",
    summary:
      "Achievement levels: your badge count is now a level (0–20) shown as a progress ring around your avatar everywhere in skilly, a progress bar on your profile and at the top of your hall, and a line on your hover card. Collect every badge and you become a Hero — a crowned ring and a \"Hero since\" date that you keep for good, even when new badges are added later. Nothing to turn on: the ring appears once you have your first badge, and hiding your achievements hides your level with them.",
  },
  {
    version: "2.3.0",
    date: "2026-09-15",
    summary:
      "Quick start now ends with an Achievements card: completing the guide earns Read the Manual, and the card explains that every locked badge on your profile tells you how to earn it, that your badges form a hall colleagues can open unless you hide it, and that these differ from the competitive badges under people's avatars. It is the one card that disappears when an administrator switches achievements off. Also corrected: the marketplace step still described the old one-plugin-per-skill layout, and now says a marketplace ships one plugin per category and that skills are invoked as /<category>:<skill>.",
  },
  {
    version: "2.2.0",
    date: "2026-09-15",
    summary: "Achievements: 20 badges for trying each part of skilly for the first time — install a skill, add a marketplace, connect over MCP, ask for or propose a skill, get published, join a discussion, watch, rate, and two habits badges (Night Shift, Weekend Warrior) judged in your own timezone. Your profile shows every badge with hints on how to earn the locked ones and a Share button; the link opens your hall for any signed-in colleague (hide it under Profile → Achievements visibility). Badges you already earned in the past are there from day one; new ones announce themselves with a toast and a bell notification. Administrators can switch the feature off under Administration → Achievements.",
  },
  {
    version: "2.1.0",
    date: "2026-09-15",
    summary: "The leaderboard now recognises the people who ask for skills: a new Requested ranking counts the skill requests each person has posted (open or fulfilled), a Request leader badge (💡, violet) marks whoever tops it all-time and over the last 30 days, and every row gains a Requests action that opens that person's requests on the Requested skills page under a \"Requested by\" banner.",
  },
  {
    version: "2.0.2",
    date: "2026-09-15",
    summary: "The header bar (search, messages, notifications and the theme toggle) now casts a small soft shadow over the page once you scroll under it, and sits flat at the top; in the light theme the shadow replaces the old hairline divider. The dark theme keeps its divider line and never shows a shadow, and on phones the header is unchanged.",
  },
  {
    version: "2.0.1",
    date: "2026-09-14",
    summary: "The \"What's new in …\" update notice no longer runs off the bottom of the screen when release notes are long: the card is capped at about 60% of the window height and the release-notes list inside it scrolls, with the heading, the ✕ and the See what's new link always in view. Keyboard users can Tab to the list and scroll it with the arrow keys.",
  },
  {
    version: "2.0.0",
    date: "2026-09-14",
    summary: "Claude Code marketplaces now publish one plugin per category instead of one per skill: a skill in the productivity and docs categories ships in both the productivity and docs plugins, a skill with no category goes into the general plugin, and you install a whole group with one command (e.g. productivity@skilly-team-a). Plugin versions are now 1.0.<n> counters that move only when a plugin's delivered files change. This is a breaking change for anyone who already added a marketplace: plugins installed under the old per-skill names keep working but silently stop updating — run /plugin uninstall <skill-slug>@<marketplace> for each and install the category plugins instead; skill invocation names change from /<skill>:<skill> to /<category>:<skill> (public marketplace: /<category>:<namespace>-<skill>). Because categories now name plugins, every category gets a permanent slug, the name general is reserved, and two names that would produce the same slug are refused with an explanation. The Categories field on the propose form and the proposal page has an ⓘ bubble explaining the grouping, the catalog accepts ?category= links, and the marketplace pages show skills and plugins side by side.",
  },
  {
    version: "1.152.0",
    date: "2026-09-14",
    summary: "Free-form tags are gone. They were never shown in the catalog or on skill pages and never worked as a filter, so the Tags field has been removed from the propose form and the proposal review page, and categories are now the single way to classify a skill. Search matches title, slug, description and usage as before (tags are no longer a hidden match term), and a plugin marketplace's keywords now come from the skill's categories instead. Existing tags were dropped, not converted into categories.",
  },
  {
    version: "1.151.0",
    date: "2026-09-10",
    summary: "The release toast is now a floating What's new card that stays until you close it — with the latest changelog lines, a version chip, and a See what's new link; reloading before closing brings it back.",
  },
  {
    version: "1.150.0",
    date: "2026-09-09",
    summary:
      "New release, one heads-up: the first time you open skilly after a new minor or major version, a small “Version X updated — see what’s new” toast appears for 7 seconds. Its link opens What’s new with a “New since your last visit” divider above the entries you haven’t seen yet. Shown once per release; patch releases stay quiet; brand-new users go through Quick start instead.",
  },
  {
    version: "1.149.0",
    date: "2026-09-09",
    summary:
      "Quick start gains a new Step 4, \"Two more ways to connect your agent\": how to add a whole slice of the catalog to Claude Code as a plugin marketplace, and how to connect Claude Code, Claude Desktop, or VS Code to skilly over MCP with no credential in any config file — with buttons straight to the Marketplaces and MCP server pages. The closing card links to both pages too, and the intro now names all three ways to consume skills.",
  },
  { version: "1.148.1", date: "2026-09-09", summary: "Account menu: the “Installed skills” entry is now “My skills” and “Added marketplaces” is now “My marketplaces”. The pages themselves and their headings are unchanged." },
  {
    version: "1.148.0",
    date: "2026-09-08",
    summary:
      "Marketplace add commands now come in three tabs — Terminal (the default; a `claude plugin marketplace add` line that works from any shell, including the Claude desktop app's Terminal panel), Claude CLI (the `/plugin marketplace add` slash command for an interactive session), and Settings file (a credential-free extraKnownMarketplaces entry for ~/.claude/settings.json or a project's .claude/settings.json, paired with the one-time git config line). Copy takes just that tab's runnable text, your last tab is remembered per browser across the Marketplaces page and Namespace administration, and switching tabs never mints a new key.",
  },
  {
    version: "1.147.1",
    date: "2026-09-08",
    summary:
      "The on/off switches for Require review and Marketplace (Administration → Namespaces) and for Require review for submissions and Claude plugin marketplace (Namespace administration) now light up in the same soft blue as the install-expiry “Never / On a date” picker when on, instead of green — one consistent active colour across the settings pages, in both themes.",
  },
  {
    version: "1.147.0",
    date: "2026-09-08",
    summary:
      "Administration and Namespace administration remember the card you were last working in (per browser) and, on your next visit, scroll it to the centre, expand it if it was collapsed, and flash it briefly. Expanding a card or using anything inside it marks it; collapsing that card, Expand all / Collapse all, or the back-to-top button forgets it. Skipped when the page opens with a #anchor or you scroll before it loads.",
  },
  {
    version: "1.146.1",
    date: "2026-09-08",
    summary:
      "Namespace settings are now on/off switches: Require review for submissions and the Claude plugin marketplace on Namespace administration, and their twins on the Administration → Namespaces card. Turning review off asks for confirmation first, since members can then publish directly; the global namespace shows a locked, always-on switch.",
  },
  {
    version: "1.146.0",
    date: "2026-09-03",
    summary:
      "New Marketplaces page under Catalog: every Claude Code plugin marketplace you can add, with its published-skill count and last sync, the namespace contact (message them, email a shared mailbox, or N/A), a Skills link to that namespace’s catalog, and an inline Install panel that generates the add command. Added marketplaces now points here instead of carrying the public-marketplace card.",
  },
  {
    version: "1.145.2",
    date: "2026-09-01",
    summary:
      "Maintainer contact is a proper field now: on Namespace administration it was an unstyled box that ignored your theme, and it had no user search. Both surfaces that edit it — the namespace page and Administration — now share one field with the user typeahead, and the address is checked before it saves (it's published as your marketplace's owner email, so a typo used to ship). Clearing a contact from Administration also works again, and confirmations on the namespace page no longer vanish the instant they appear. Every text box and dropdown in the app now shares one style, so forms look the same wherever you meet them.",
  },
  {
    version: "1.145.1",
    date: "2026-09-01",
    summary:
      "The Category filter row now slides open and closed instead of snapping, on both the catalog and Requested skills — a 0.2s height-and-fade that moves with the chevron. Reduced-motion browsers still get the instant toggle.",
  },
  {
    version: "1.145.0",
    date: "2026-09-01",
    summary:
      "Claude Code plugin marketplaces: add skilly straight into Claude Code with /plugin marketplace add. A platform-wide public marketplace carries every org-visible skill, and each namespace can publish its restricted skills as its own — toggled on the new Namespace administration page, with the marketplaces you've added listed under Added marketplaces.",
  },
  {
    version: "1.144.2",
    date: "2026-09-01",
    summary:
      "The two connect snippets on the MCP page now copy the way a minted install command does: the copy control sits inside the box rather than beside it, clicking anywhere in the box copies the whole snippet, and both confirm with the same “✓ Copied” message. The control stays put when a long line scrolls sideways, and selecting text inside a snippet no longer triggers a copy — so you can still drag out just the server URL from the mcp.json block.",
  },
  {
    version: "1.144.1",
    date: "2026-08-31",
    summary:
      "Hardening for the new MCP server: three pieces of text handling that parsed values straight off the network — the Authorization header an agent sends, and the registry URL used to build the OAuth discovery documents — were rewritten so a deliberately awkward input (a header padded with thousands of spaces, a URL ending in thousands of slashes) can no longer make them slow. Nothing behaves differently; the same inputs are accepted and rejected as before, just always quickly.",
  },
  {
    version: "1.144.0",
    date: "2026-08-31",
    summary:
      "New: connect a coding agent straight to skilly over MCP. Add the server from the new MCP page in your account menu, approve it once with Entra ID, and your agent can search the catalog, read a skill's instructions and files live, get install commands, and file proposals, comments, ratings and requests as you — never more than your own permissions, and never review decisions or admin actions. Anything an agent creates is labelled “via MCP” so reviewers can tell, connections are revocable at any time, and platform admins get an on/off switch plus a per-client block.",
  },
  { version: "1.143.0", date: "2026-08-31", summary: "The catalog's category filters now fold away. The Category row starts closed, showing just how many categories there are, and one click opens the full set — so a long list of categories no longer pushes the results down the page. It opens by itself whenever a category filter is already on, so a filtered catalog always shows you why, and skilly remembers whether you keep it open or closed. The Harness, Source, My Skills and Official filters are unchanged. Requested skills gets the same treatment: its filters now sit in labelled Category and Harness rows below the toolbar instead of one long line, the Category row folds the same way, and each filter now shows a count. Those counts and the filters on offer come from the server now, so they no longer shrink as you narrow the list — picking a category can't make the other categories disappear. Requested skills also now remembers your filters, your Mine toggle and your cards/list choice between visits, the way the catalog already did." },
  { version: "1.142.2", date: "2026-08-26", summary: "Catalog cards are now all exactly the same height, so a grid no longer has one tall card stretching its whole row and leaving the cards beside it with a big empty gap. A long skill description is trimmed to four lines and a long name to two, with the full text on hover; the row of category chips is trimmed to a single line, fading out at the edge where it is cut. Long namespaces are shortened with a … (hover to see the whole thing), which leaves room for the labels that matter — Official, external, restricted and archived stay visible, and a card's rating and install count can no longer be pushed off the bottom. The same tidying applies to the Featured and Recently published sections on the home page, the “Skills you might like” suggestions, and the Requested skills cards. The compact list view is unchanged, and nothing about the skills themselves changed — every description is still shown in full on the skill's own page." },
  { version: "1.142.1", date: "2026-08-11", summary: "Phone fix for skill discussions: the comment box, the Post button, the comments themselves and the delete link used to run off the right-hand side of the Discussion card, leaving the page scrolling sideways. The culprit was anything too wide to break — a mention chip carrying a long skill name, or a bare link pasted into a comment — which stretched the open card's contents beyond the card. Mention chips now wrap onto the next line like ordinary text (the coloured pill is redrawn on each line, so it still reads as one chip), long links break instead of overflowing, and an open card's contents can no longer be wider than the card. The same guard applies to every expandable card in skilly, so the Administration and Requested skills cards are protected from the same problem. Nothing changes on a desktop screen." },
  { version: "1.142.0", date: "2026-08-11", summary: "Every version on a skill page now shows exactly which files changed. Expand “what changed” on a version and, under the author's note, you'll find the real file list compared against the version right before it: what was added, modified or removed, with a click-to-open line-by-line diff for text files — the same view reviewers get on a proposal. It works for hosted and external skills alike, needs no extra permissions (anyone who can open the skill can see it), and is computed only when you expand a row. A skill's very first version has nothing to compare against, so it shows no file list. Related fix on the propose form: the “What changed” note used to pre-fill with “Updated metadata” and stay that way even after you attached new files — it now clears the moment you supply a real source, so a version that ships file changes is never labelled as a metadata-only tweak. A note you typed yourself is never overwritten." },
  { version: "1.141.0", date: "2026-08-05", summary: "You can now mention things in every discussion and chat: type # to mention a skill and @ to mention a person — a picker pops up as you type, and the reminder line under each message box shows the shortcuts. Mentions become little chips: click a person to see the skills they maintain (hover for their profile card), click a skill to open it. Mentioning someone notifies them directly — each mention pings (and emails) individually, and the existing “Discussion comments” switch on your Profile now mutes mentions too. A skill you're not allowed to see shows as “a restricted skill” to you, never by name. The header search also gained a people mode: start with @ to find a person and jump to their skills. And skill Discussion cards now start expanded — collapse one and skilly remembers your preference on this browser for all of them; opening a discussion no longer marks it read until you actually scroll it into view." },
  { version: "1.140.1", date: "2026-07-31", summary: "Fixed the Active users graph on the Administration page: picking “All” used to show a single dot instead of a line whenever skilly had been collecting activity for less than two calendar months, because it always grouped the history into monthly averages. The graph now chooses its grouping from how much history actually exists — day by day for the first three months, then weekly, then monthly once there's over two years — so “All” shows a real line from the very first days. The 90d view now also plots one point per day rather than weekly averages, matching the Usage page. And when there are only one or two points to show, the graph marks them with visible dots so a brand-new deployment's history is never invisible." },
  { version: "1.140.0", date: "2026-07-28", summary: "Hover anyone's profile picture — anywhere in skilly — and a small card now shows who they are: their job title, department and office from Entra ID, plus their name, email (click to mail them), whether they're online right now, and any leaderboard badges they hold, spelled out. On a phone or tablet, press and hold the picture instead; the trade-off is that avatars no longer offer the browser's own “Save image” menu. Keyboard users can tab to a picture to open the card and press Escape to close it. People who haven't signed in yet — or whose details Entra doesn't carry — simply show “No directory information”, and there's a new Directory details switch on your Profile page if you'd rather keep your title, department and office private." },
  { version: "1.139.0", date: "2026-07-23", summary: "The header search box now has a clear button: the moment you type anything, the CTRL+K hint on the right of the box turns into a small ✕. Click it — or press Escape — to empty the box in one go, with the cursor left in place so you can retype straight away. On the pages where the box filters a list (Catalog, Installed skills, Usage, Requested skills) clearing also instantly restores the full unfiltered list, and opening a shared “…?q=” link shows the ✕ right away. Escape now always clears the box (it used to just close the suggestions dropdown). The CTRL+K shortcut is unchanged." },
  { version: "1.138.0", date: "2026-07-22", summary: "Proposing a new version of a skill now requires a short plain-text “What changed” note (no Markdown), pre-filled with “Updated metadata” for metadata-only re-versions. It's shown per version on the skill page — with the latest version's note featured near the top — and to reviewers. A skill's first version (and promotions to global) don't ask for one. Reviewers also get a new file-change view on the review page: every file is marked added, modified, removed, or unchanged against the skill's latest stable version, with an inline line-by-line diff for text/Markdown files and a download for the rest. It works for both hosted uploads and external (pointer) skills — a pointer proposal's files are fetched from its pinned source on demand while you review." },
  { version: "1.137.1", date: "2026-07-22", summary: "The contributor leaderboard now formally shows only the top 100 people for the selected metric and time window — a fixed cap that can't be raised. This has effectively been the case all along; it's now a documented, enforced limit rather than an incidental default. No change to how anyone is ranked." },
  { version: "1.137.0", date: "2026-07-22", summary: "On the Requested skills page, search moved up into the top bar. The header search box now reads “Search requests…” and live-filters the list of requests as you type — matching on title and description — instead of doing its usual registry search. The query is kept in the page address, so a filtered view can be shared or bookmarked and survives a reload. The page's own separate search box (which did the same job) has been removed; the “Mine” toggle, the admin state filter, the category/tool filters, and the cards/list toggle are unchanged. The catalog search, and the header search on every other page, are also unchanged." },
  { version: "1.136.0", date: "2026-07-22", summary: "On the Usage dashboard, the top-bar search box now reads “Search usage” and live-filters your usage list as you type — matching skills by title, slug, or namespace (case-insensitive) across your whole entitled list, not just the rows currently on screen. The query is kept in the page URL, so it survives a refresh and can be shared as a link, and clearing the box restores the full list. This replaces the separate in-page search box that used to sit above the skills list, so the Usage page now works exactly like the Catalog and Installed skills pages: one search box, up in the header." },
  { version: "1.135.0", date: "2026-07-22", summary: "On the Installed skills page, the top-bar search box is now labelled “Search installed skills” and filters your installed list as you type — a case-insensitive match against each skill's title and its @namespace/slug — instead of searching the registry. It filters instantly from the first character, works the same in the platform-admin “System installs” view, and shows a clear “no matches” message when nothing fits; clearing the box brings the whole list back. Everywhere else the search box still searches the registry as before." },
  { version: "1.134.1", date: "2026-07-21", summary: "Discussion card fix: on a phone, opening the emoji picker in the comment composer no longer pushes the picker off the left edge of the screen. Because the emoji button sits at the left of the composer, its picker now opens rightward (and stays within the screen) instead of leftward. The emoji picker in chat threads is unchanged." },
  { version: "1.134.0", date: "2026-07-21", summary: "Skill pages now have a Discussion card, tucked under Maintainers and collapsed by default with a live comment count. Anyone who can see a skill can read and comment; each comment shows the author's avatar, the date and time, and a pill for the skill version it's about (picked in the composer, defaulting to the latest release) that you can click to jump to that version. Comments support markdown and emoji, up to 500 characters, newest first with a “Show more” beyond 100. Maintainers, a namespace's admins, and platform admins can delete any comment. Watchers and maintainers get notified of new comments (one coalesced alert per skill until you read it), with a new “Discussion comments” switch on your profile to turn those off." },
  { version: "1.133.0", date: "2026-07-21", summary: "Delete User Info: choosing a “Replace maintainer to” user now also moves the deleted person's leaderboard standing to them — their credited installs (and the “skills adopted” count they drive) are reassigned instead of erased, so the board's history is retained under the successor. Credits that would break the no-self-credit rule (installs the replacement performed themselves) or double-count an install the replacement was already credited for are dropped rather than moved, and “requests fulfilled” deliberately stays with the deleted account (it records who actually did the work). The confirmation panel spells this out, the result message reports how many credits moved, and deleting without a replacement still erases the stats as before." },
  { version: "1.132.0", date: "2026-07-21", summary: "You can now keep improving a proposal while it's in review: until a reviewer decides, the proposer can edit the metadata (title, description, categories, tags, tool/harness, usage) and — for hosted skills — upload a replacement bundle, straight from the proposal page. Every save is a new attributed revision (no state change, the proposed version number stays locked, and a pointer skill's source stays frozen); reviewers are notified of every update so nothing changes silently. Replacement bundles pass the same scanning and duplicate checks as the original upload, and the superseded staged bundle is cleaned from storage immediately. To close the loop, accepting a proposal is now pinned to the exact revision the reviewer inspected — if the proposer updated it in the meantime, the accept is refused and the reviewer sees the current revision first." },
  { version: "1.131.1", date: "2026-07-21", summary: "Administration fix: typing in the “Delete User Info” card's user search (and the other in-card typeahead menus) showed its results clipped inside the card — invisible below the card's edge. An open admin card no longer clips its contents once its expand animation finishes, so the result list now drops down over whatever sits below, as intended." },
  { version: "1.131.0", date: "2026-07-20", summary: "Large skill bundles now upload reliably: a bundle bigger than the new “Upload chunk size” setting (Administration → Maximum upload size; 1–50 MB, default 5 MB) is sent in pieces with a live progress bar — on both the propose form and a proposal's replacement upload — so a reverse proxy's request-size limit can no longer cut the upload off mid-transfer (previously an opaque 500). Failed pieces retry automatically; an abandoned upload's staged pieces are cleaned up after 2 hours. A single-request upload that still arrives broken now gets a clear error instead of “internal error”." },
  { version: "1.130.0", date: "2026-07-20", summary: "Friendlier “file too large” handling: uploading a bundle that a reverse proxy in front of skilly rejects (HTTP 413 with no readable message) now shows a clear explanation quoting your file's size — e.g. “This bundle (34 MB) is too large for the server to accept” — instead of a raw “Upload failed (HTTP 413).” Skilly's own over-the-cap rejection message (which quotes the configured maximum) is unchanged. For admins, app-origin 413s are now recorded in the System log alongside 403/409/422/429, with a new 413 filter chip; note a proxy-origin 413 never reaches skilly and so can't appear there — the deployment manual now covers aligning the proxy's body limit with the configured upload cap." },
  { version: "1.129.0", date: "2026-07-17", summary: "Your profile has a new “Skills I maintain” section with two switches: Upstream drift (alerts when an external skill's pinned source changes upstream) and New versions (alerts when a skill you maintain publishes). Turning one off stops that alert entirely — in-app and email — though skills you explicitly watch keep notifying you of new versions either way. Drift alerts also got quieter for everyone: a persistently-drifted skill now pings its maintainers once when the drift first appears, instead of every day until it's re-versioned — it pings again only if the source recovers and later drifts anew. The audit log and scan reports keep recording every detection regardless." },
  { version: "1.128.1", date: "2026-07-17", summary: "Leaderboard wording fix: the “N skills proposed” stat (and its “Skills proposed” sort option and “Proposals leader” badge) are now labeled “skills adopted” / “Adoption leader”. The number itself hasn't changed — it only ever counted skills that someone else has installed — but the old label read as a raw proposal count, so a skill you'd proposed with no installs yet made it look like you'd proposed nothing." },
  { version: "1.128.0", date: "2026-07-17", summary: "Skill maintainers: getting an accepted new version of a skill published — through review, a direct publish, or a metadata-only re-version — now automatically adds you as an explicit maintainer of that skill, the same courtesy skilly has always extended to a brand-new skill's creator. It only adds you if you can already see the skill, never duplicates an entry you already hold (explicitly or as a namespace admin), and you can always remove yourself from a skill's Maintainers list afterward." },
  { version: "1.127.0", date: "2026-07-16", summary: "Sharing a skilly link now shows a branded preview card: pasting the URL into Slack, Teams, or a social post unfurls to a navy card with the skilly wordmark, cyan diamond, and tagline (Open Graph + Twitter large-image tags). The card is a single app-wide image — it deliberately carries no per-skill details, so nothing about a restricted skill can leak to an unauthenticated link preview. The preview URL is absolute when PUBLIC_BASE_URL is configured, and simply degrades gracefully if it isn't." },
  { version: "1.126.13", date: "2026-07-16", summary: "The header search box's keyboard shortcut is now Ctrl+K (Cmd+K on Mac) instead of Ctrl+F, freeing up the browser's native find-in-page shortcut." },
  { version: "1.126.12", date: "2026-07-15", summary: "Security hardening (no visible change): the SCIM worker's filter parser (GET /Users and GET /Groups) now checks that the incoming filter query parameter is actually a string before parsing it, closing a type-confusion gap a code scanner flagged — a request sending the filter parameter more than once (which frameworks parse as an array) previously reached the sanitizing regex as a non-string value with array semantics instead of being rejected outright. Normal Entra provisioning traffic, which always sends a single filter value, is unaffected." },
  { version: "1.126.11", date: "2026-07-15", summary: "Security hardening (no visible change): the pasted install-command parser (used by the proposal form's paste-to-fill accelerator) no longer strips wrapping quote characters with a regular expression that could be made to run in polynomial time on adversarial pasted text (a denial-of-service risk flagged by code scanning). It now strips them with the same direct linear scan already used for pointer origin URLs, with identical results for every valid command." },
  { version: "1.126.10", date: "2026-07-15", summary: "Security hardening (no visible change): rendering a notification's [label](url) links for email (HTML and plain-text parts) no longer uses a regular expression that could be made to run in polynomial time on maliciously crafted notification text (a denial-of-service risk flagged by code scanning). It now scans for markdown links with a direct linear-time pass, with identical output for every valid link." },
  { version: "1.126.9", date: "2026-07-15", summary: "Quick start's “If you're new to the AI skill game” prerequisites now also cover Git, alongside Node.js and Python — with a Download Git button, an explanation that the npx skills add command clones a git repository behind the scenes, a note that macOS/Linux usually already have it, and a git --version check added to the verification command block." },
  { version: "1.126.8", date: "2026-07-15", summary: "Security hardening (no visible change): the tag-name/attributes split inside the admin email-wrapper sanitizer's per-tag regex no longer uses a regular expression that could be made to run in polynomial time on a maliciously crafted, malformed HTML tag (a denial-of-service risk flagged by code scanning, in addition to the wrapper-level tokenizer hardened in 1.126.6). Well-formed tags in a saved wrapper template are sanitized exactly as before." },
  { version: "1.126.7", date: "2026-07-15", summary: "Security hardening (no visible change): the private/loopback IP classifier used for SSRF and DNS-rebinding checks on pointer-skill hosts no longer uses a regular expression that could be made to run in polynomial time on a long, '%'-heavy resolved address (a denial-of-service risk flagged by code scanning). It now strips the IPv6 zone id with a direct string split, with identical results for every real address." },
  { version: "1.126.6", date: "2026-07-15", summary: "Security hardening (no visible change): the admin-authored email wrapper HTML sanitizer no longer uses a regular expression that could be made to run in polynomial time on a maliciously crafted wrapper (a denial-of-service risk flagged by code scanning). It now scans the HTML with a linear-time hand-written parser, with identical sanitization results for every valid wrapper." },
  { version: "1.126.5", date: "2026-07-15", summary: "Security hardening (no visible change): the pointer-skill subdir normalizer used for duplicate detection no longer uses a regular expression that could be made to run in polynomial time on a subdir value with many slashes (a denial-of-service risk flagged by code scanning). It now strips leading/trailing slashes with a direct scan, with identical results for every normal subdir." },
  { version: "1.126.4", date: "2026-07-15", summary: "Security hardening (no visible change): the pointer-skill URL normalizer used for duplicate-origin matching no longer uses a regular expression that could be made to run in polynomial time on a maliciously crafted origin URL (a denial-of-service risk flagged by code scanning). It now strips wrapping quote/backtick characters with a direct scan, with identical results for every real URL." },
  { version: "1.126.3", date: "2026-07-15", summary: "Security hardening (no visible change): the admin-authored HTML email wrapper's link/image sanitization now allowlists URL schemes instead of denylisting them — javascript:/vbscript: links were already blocked, but this closes a gap where a data:image/svg+xml or data:application/xhtml+xml link could have smuggled in executable script. Ordinary http(s), mailto, and inline PNG/JPEG/GIF/WebP images in the wrapper template are unaffected." },
  { version: "1.126.2", date: "2026-07-15", summary: "Security hardening (no visible change): the SCIM worker's filter parser (used by GET /Users and GET /Groups for Entra's userName/externalId/displayName eq lookups) is now immune to a crafted-input slowdown a code scanner flagged — the matching pattern was rewritten to remove an ambiguity that could make a long, specially-shaped filter value take much longer than normal to reject, and incoming filter text over 200 characters (already far beyond any real Entra filter) is now rejected outright before parsing. Normal Entra provisioning traffic is unaffected." },
  { version: "1.126.1", date: "2026-07-15", summary: "Security hardening (no visible change): the SKILL.md frontmatter parser used at bundle upload/mirror no longer uses a regular expression that could be made to run in polynomial time on a maliciously crafted SKILL.md (a denial-of-service risk flagged by code scanning). It now splits each frontmatter line on its first ':' directly, with identical results for every valid skill." },
  { version: "1.126.0", date: "2026-07-14", summary: "Security hardening: the SCIM + git worker now rate-limits every one of its HTTP endpoints — the git smart server, SCIM provisioning, and the /healthz, /readyz, and /metrics endpoints — sharing a per-IP cap of 100 requests every 15 minutes and replying with HTTP 429 (plus a Retry-After header) once a caller exceeds it. This is a denial-of-service backstop for the worker (the web app was already rate-limited); normal Entra sync, git clones, and health probes stay well under the cap, so there's no visible change to normal use." },
  { version: "1.125.1", date: "2026-07-13", summary: "Security hardening (no visible change): when checking or mirroring a skills-hub.ai skill, skilly now builds the address it contacts from the validated skill slug and the fixed skills-hub host, instead of reusing the raw text typed into the proposal form. The host was already locked to skills-hub.ai, so this closes a theoretical request-forgery avenue and satisfies the code scanner — a normal skills-hub URL behaves exactly as before." },
  { version: "1.125.0", date: "2026-07-13", summary: "Fixed: two audit entries written at the same instant could be recorded with their order swapped, after which the audit log's “Verify integrity” check would falsely — and permanently — report a broken hash chain (the same race caused an intermittent CI test failure). New entries are now strictly ordered, the migration automatically repairs any log already affected, and real tampering is still detected exactly as before." },
  { version: "1.124.0", date: "2026-07-12", summary: "Security: install links now stop working the moment their owner is deactivated in Entra. The git gateway refuses any personal install token whose owning user isn't active — even when the deactivation arrived through a sync path that doesn't revoke tokens — so an ex-employee's copied install commands can't fetch skills anymore. To whoever tries, the refusal looks exactly like any invalid token; platform admins additionally see each attempt in the System log as a new “install token refused: owner inactive” event (the only 401 the log records). System installs for CI pipelines are unaffected, and re-enabled users simply mint a fresh install." },
  { version: "1.123.0", date: "2026-07-10", summary: "System message: the announcement can now be up to 100 characters (was 50), and the duration selector adds two longer options after 1d — 1w (one week) and 1m (a fixed 30-day span). Everything else is unchanged: saving still replaces the current message and restarts the countdown from now, and it still disappears on its own once the time elapses." },
  { version: "1.122.1", date: "2026-07-10", summary: "System message pill: fixed the header announcement pill on desktop so a long message truncates with an ellipsis (full text still on hover) instead of overflowing behind the messages/bell/theme-toggle buttons. On mobile the pill now drops onto its own full-width line below the search box — beneath the header buttons and search — and wraps to show the whole message (no hover on touch), instead of being squeezed onto the icon row." },
  { version: "1.122.0", date: "2026-07-10", summary: "Requested skills: a request's detail page now has a “Fulfil with an existing skill…” search box next to Propose a skill. Pick a matching skill and the button swaps to Propose an existing skill — one click immediately fulfils the request (no review needed, since the skill's already published), credits you the same as building one, and notifies the requester. Only org-visible skills are searchable here, so the link is always openable by whoever asked." },
  { version: "1.121.0", date: "2026-07-10", summary: "Administration → Currently online now shows the page each user was last seen on, between their name/email and the “active … ago” pill (e.g. “Skill: SEO Checklist”, “Administration”, “—” if not yet known). It updates automatically as people navigate the app." },
  { version: "1.120.0", date: "2026-07-10", summary: "Usage dashboard: a skill's Top installers and Top viewers lists (in its expanded drill-down) now collapse to the top 5 people when there are more, with a Show more / Show less button at the bottom of each list. Each list expands and collapses independently, and expanding reveals everyone already returned for that window (no extra loading)." },
  { version: "1.119.0", date: "2026-07-10", summary: "Platform admins can now post a short system-wide message: a new “System message” card in Administration lets you set up to 50 characters of text with an expiration of 1h/4h/8h/1d, shown as an accent-colored pill in every signed-in user's header between the search box and the messages button. Saving always replaces the current message and restarts the countdown from now; it disappears automatically once the time elapses, or you can clear it immediately. It's a separate, dedicated mechanism — it never appears in notifications, the messages menu, or email." },
  { version: "1.118.0", date: "2026-07-10", summary: "Security hardening: the web app's Content-Security-Policy is now nonce-based per request, dropping the old 'unsafe-inline' allowance for scripts so an injected inline script can no longer execute. Operators can choose the posture with a new CSP_MODE setting — enforce (the default), report-only (a no-block shakedown that reports violations to a new /api/csp-report endpoint), or off (revert to the previous policy) — and the SCIM/git worker now sends baseline nosniff / frame-deny / no-referrer headers on every response. No visible change to how the app looks or behaves." },
  { version: "1.117.1", date: "2026-07-10", summary: "Overview page: the “Featured skills” section moved up — it now sits directly below the stats row and above the “Installing is one command.” explainer (previously it appeared lower, just above “Recently published”). Nothing else about it changes: still shown only to signed-in users, visibility-filtered per viewer, newest-pinned-first, and hidden entirely when nothing is featured." },
  { version: "1.117.0", date: "2026-07-09", summary: "Featured skills: platform admins can now spotlight skills onto the home page. A new Spotlight / ✓ Spotlighted toggle on a skill's page (admins only) pins it to a new “Featured skills” section on the Overview, shown just above “Recently published”. The section is visibility-filtered per viewer (restricted skills never leak), lists only installable skills newest-pinned-first, and hides entirely when nothing is featured. A new Administration setting caps how many skills can be featured at once (default 10, range 1–50) — at the cap you're asked to remove one before spotlighting another. Archiving a skill, or yanking its last remaining version, automatically un-features it." },
  { version: "1.116.0", date: "2026-07-09", summary: "Notification emails are now human-readable instead of raw data. The subject reads “Skilly - <what happened>” (e.g. “Skilly - Direct message”, “Skilly - New version published”, “Skilly - Proposal accepted”) and the body is a plain sentence with a clickable link to the right place — no more event codes or JSON. Every notification type is covered (messages, proposals, published versions, upstream drift, official skills, fulfilled requests), the in-app inbox labels match the email subjects, and a direct-message email now links straight to that conversation." },
  { version: "1.115.2", date: "2026-07-08", summary: "Administration → Currently online: the activity-window toggle (5m/1h/8h/24h/30d) and its caption moved down to sit directly above the “Search online users” box, with the toggle right-aligned — mirroring the range toggle on the Active-users trend chart just above it." },
  { version: "1.115.1", date: "2026-07-07", summary: "Fixed: collapsed Administration cards were showing a thin sliver of their body content below the header. A collapsed card now shows only its title and the compact status summary — nothing else peeks out." },
  { version: "1.115.0", date: "2026-07-07", summary: "The Administration page is now a proper platform console: every card (not just Namespaces and Email notifications) collapses, starts collapsed, animates open/closed, and remembers its own open/closed state per browser — with a compact live value on each collapsed header (and the SCIM sync and email-status pills always visible so a broken sync or channel never hides). A new Expand all / Collapse all control at the top opens or closes everything at once, and the page header now reads “Run the platform.” instead of focusing only on namespaces." },
  { version: "1.114.1", date: "2026-07-07", summary: "Fixed: the leaderboard sorted install counts as text, so once counts had different digit lengths someone with 9 installs could rank above someone with 80 (and the “Installs leader” badge could crown the wrong person). Rankings — and the installs tie-breaker on the other three sorts — are numeric again." },
  { version: "1.114.0", date: "2026-07-07", summary: "Email notifications: skilly can now email you your notifications alongside the in-app inbox. A new profile toggle (on by default) lets anyone opt out of notification email entirely. Platform admins get a collapsible “Email notifications” card on the Administration page to connect a Microsoft 365 service mailbox (sign-in via Entra; sent through Outlook/Graph, with automatic token renewal and a status pill when delivery is down), author the HTML look of the emails in a rich-text editor around a required [SYSTEM MESSAGE] placeholder, send themselves a test email, and disconnect the account — all audited. Emails always carry the same links as the in-app notification plus a “Manage email notifications” footer; chat alerts email at most once per conversation until read; the env-configured SMTP channel keeps working as a plain-text fallback." },
  { version: "1.113.1", date: "2026-07-06", summary: "Pointer skills now go by one name everywhere: the Catalog's Source filter says “External” (was “Mirrored”), matching the external pill on skill cards and the detail page's “External source” panel, and the dashboard stat is now simply “External” (was “External / mirrored”)." },
  { version: "1.113.0", date: "2026-07-06", summary: "Proposing a new version can now change everything but the slug: the title, description, categories, tags, and tool/harness are all editable (they update the skill when the version is accepted — only visibility stays a separate management action), and the files are optional — “Keep current files” (the new default) reuses the latest stable version's files byte-for-byte for metadata-only re-versions, as long as at least one field actually changes. Reviewers see an explicit “Changes on accept” old → new diff plus a “Files: unchanged — reuses v…” note, and the file browser works for reused pointer mirrors too." },
  { version: "1.112.2", date: "2026-07-06", summary: "Fixed: on a skill's page, the install version dropdown (“Install latest” / “Install v…”) and the external-skill download-format dropdown (.skill / .tar.gz) now close when you click anywhere outside them or press Escape — previously they stayed open until you picked an option." },
  { version: "1.112.1", date: "2026-07-06", summary: "Administration → Currently online: the activity-window toggle now offers 5 minutes (still the default), 1, 8, or 24 hours, or 30 days — replacing the old 15/30-minute steps with a month-long window. Your pick is still remembered per admin in the browser." },
  { version: "1.112.0", date: "2026-07-03", summary: "External (Pointer) skills' Download button is now a format dropdown: choose .skill (the default — skilly re-packs the mirrored archive as a ready-to-import skill bundle) or .tar.gz (the mirror exactly as stored). Hosted skills keep downloading the original upload unchanged." },
  { version: "1.111.5", date: "2026-07-03", summary: "The review queue's per-row “Delete this proposal” control is now a small ✕ button — the same ghost ✕ used by other inline remove/clear controls (e.g. the admin user-picker) — instead of a trash icon." },
  { version: "1.111.4", date: "2026-07-03", summary: "The Catalog's sort toggle now shows an icon on every option: “↗ Popular” (and “◎ Relevance” while searching) join the existing “★ Top rated” and “↻ Latest”." },
  { version: "1.111.3", date: "2026-07-03", summary: "Fixed: on the Administration page, the “Delete User Info” user-search dropdowns (find a user to delete / replace maintainer) now close when you click anywhere outside them, instead of staying open until a result was picked or the text cleared." },
  { version: "1.111.2", date: "2026-07-03", summary: "The Administration page's namespace management (search, review filter, “Create a namespace”, and the per-namespace editors) now lives in a single collapsible card at the bottom of the page. It starts collapsed — the header shows the total namespace count — and remembers whether you left it open or closed." },
  { version: "1.111.1", date: "2026-07-03", summary: "Fixed: on the Administration page, the user-search result dropdowns in “Delete User Info” (find a user to delete / replace maintainer) were painting underneath the “Currently online” card instead of on top of it — search results are now fully visible above the cards below." },
  { version: "1.111.0", date: "2026-07-03", summary: "Administration → Currently online now lets each admin pick how generous “online” is: a toggle in the card header selects the activity window — 5 minutes (default), 15 or 30 minutes, or 1, 8, or 24 hours (the long windows effectively show who was active today). The choice is remembered per admin in the browser; the DAU/WAU/MAU counters and trend chart keep their fixed windows." },
  { version: "1.110.0", date: "2026-07-03", summary: "System installs: platform admins get a “System install” checkbox next to a skill's install controls that mints a platform-owned install for CI pipelines and org tools — not tied to any user, valid regardless of later visibility changes, and audited on mint, uninstall, and reactivate. A new Mine / System installs toggle on Installed skills lets any platform admin see and manage them (with a System install pill, who minted it, and the client IP); the usage drill-down shows their clones as a separate “System install” bucket, and they never earn leaderboard credit." },
  { version: "1.109.0", date: "2026-07-03", summary: "Top contributors now wear leader badges under their avatar, everywhere their photo appears — chat, the messages menu, the leaderboard, proposal and request pages, maintainer lists, admin pickers, and their own profile. Four badges match the leaderboard stats (Installs, Proposals, Fulfillment, and Watch leader), each in an all-time variant (with a little crown) and a last-30-days variant; ties share the badge, and hovering one names it, e.g. “Installs leader — all time”." },
  { version: "1.108.1", date: "2026-07-03", summary: "The account menu (bottom-left) and the topbar messages dropdown now open and close with a brief animation instead of appearing instantly; on mobile the messages panel slides up as a sheet." },
  { version: "1.108.0", date: "2026-07-03", summary: "Fixed: proposing a Pointer skill from the skills-hub.ai registry no longer pins the ref to “main” (a branch the registry doesn't have), which made every mirror attempt fail with a 404. For a skills-hub source the field is now “Pinned version”: it fills itself with the registry's latest version, autocompletes the published ones, and warns on a version that doesn't exist — and skilly rejects a branch-like ref at submission instead of letting the mirror dead-letter." },
  { version: "1.107.0", date: "2026-07-03", summary: "The leaderboard now has a fourth stat, “skills watched” — the number of skills a person maintains that someone else is watching — with a matching Watched rank-by option. Watching your own skill never counts toward it." },
  { version: "1.106.1", date: "2026-07-02", summary: "A fulfilled skill request's page now has a prominent “Open the skill →” button (in the main action row) that jumps straight to the skill that fulfilled it, instead of just a small link in the “Fulfilled by …” banner." },
  { version: "1.106.0", date: "2026-07-02", summary: "Platform admins can now filter the Requested skills page by request state — Open (default), Fulfilled, or All — beside the search bar, so they can review what's already been fulfilled, not just what's still open. The selector is admin-only (everyone else still sees the org-wide open list); fulfilled rows show a status pill." },
  { version: "1.105.0", date: "2026-07-02", summary: "Reviewers can now permanently delete a proposal from the review queue (or its detail page) — housekeeping for spam, duplicates, test submissions, or mistakes, distinct from rejecting it. It's silent (the submitter isn't notified) and audited. Accepted proposals can't be deleted (they're the record of a published version); the delete removes the proposal, its revisions, and its review discussion, while the audit trail is kept." },
  { version: "1.104.0", date: "2026-07-02", summary: "Fixed: proposing a skill for a request and publishing it directly (in a namespace where review is off) now fulfils the request too — previously only going through review-and-accept did. Requested skills gains a “Mine” toggle to see your own requests in any state (open or fulfilled, with a status pill), instead of just the org-wide open list." },
  { version: "1.103.0", date: "2026-07-02", summary: "Skill requests now have a Discussion card — any signed-in user can chat about a request (ask questions, offer to build it), not just the requester. The requester's own messages are tagged “Original Requester”. Discussions show up in the Messages window and send notifications just like a proposal's review discussion, and lock once the request is fulfilled." },
  { version: "1.102.0", date: "2026-07-02", summary: "Quick start now opens with “If you're new to the AI skill game” — a beginner-friendly section on installing Node.js and Python (with download links) and opening a command line on Windows, macOS, or Linux to verify the install, since skills run on your own machine. The same guidance is now in the User Manual (§5.2)." },
  { version: "1.101.0", date: "2026-07-02", summary: "Requested skills now gets the same “new to you” treatment as the Catalog: the sidebar item shows a 1–9+ count of open requests posted since your last visit, and each new-to-you request carries a “new” tag on its card or row until you next open the page. Editing an already-seen request doesn't bring the tag back." },
  { version: "1.100.2", date: "2026-07-02", summary: "Renamed the admin's \"Remove\" button on a skill request's page to \"Delete\", for clarity (it already permanently deletes the request)." },
  { version: "1.100.1", date: "2026-07-02", summary: "Withdrawing your own skill request now permanently deletes it (previously it was just hidden from the Requested skills list) — the confirmation now says so, and this can't be undone. Only the requester can withdraw their own request; admin removal is unchanged." },
  { version: "1.100.0", date: "2026-07-02", summary: "One-time cleanup: skill requests that were removed by an admin before removal became a permanent delete are now purged from the database, matching the current behavior." },
  { version: "1.99.1", date: "2026-07-02", summary: "Platform admins removing a skill request from its details page now permanently delete it, instead of just hiding it from the Requested skills list — the confirmation now says so, and this can't be undone. Withdrawing your own request is unchanged." },
  { version: "1.99.0", date: "2026-07-02", summary: "Skill requests (“I want a skill”) are now text-only: the optional example-files upload has been removed from the request form, along with the “Skill request example files” admin setting that controlled the file count and size limits. Existing requests and their pages are unaffected; only the file attachments and their download links are gone." },
  { version: "1.98.1", date: "2026-07-02", summary: "Posting a skill request now locks the form while it's being posted: pressing “Post request” dims the whole form so nothing can be edited mid-send, with the button showing “Working…”, and it stays locked while the new request page opens. The lock lifts if a similar-request warning appears (so you can read it and decide) or if there's an error. Editing any field after that warning now re-checks for similar requests before posting, instead of posting the changed request unchecked." },
  { version: "1.98.0", date: "2026-07-02", summary: "Administration gains a “Skill request example files” setting: platform admins now control how many example files an “I want a skill” request may carry (1–20 via a number spinner, default 5) and the largest allowed size of each file (same size steps as the upload limit, default 100 MB, per file). The request form shows the active limits and enforces them; lowering a limit never affects already-posted requests." },
  { version: "1.97.0", date: "2026-07-02", summary: "New “Request a skill”: on the Propose page, flip the new “I want a skill” toggle to post a request for a skill that doesn't exist yet (title, categories, description, usage, tool — plus optional example files for whoever builds it). Requests appear on a new “Requested skills” page (below Propose a skill); opening one offers a “Propose a skill” button that pre-fills the propose form, and when that proposal is accepted the request is fulfilled — it leaves the list and the requester is notified with a link to the new skill and who built it. The leaderboard gains a “requests fulfilled” stat and a rank-by toggle: Installs (default), Skills proposed, or Requests fulfilled. Similar-looking requests get a friendly heads-up before posting (you can post anyway), requesters can withdraw their open requests, and platform admins can remove any." },
  { version: "1.96.0", date: "2026-07-02", summary: "skilly is restyled to the Scalefocus brand: navy and cyan replace the previous warm palette, headings are now Montserrat with Open Sans body text, and status colors follow the brand's green/orange/red. Both light and dark themes carry the new identity, and skilly gets its own product mark — the wordmark's dot is now a cyan diamond, echoed in the new browser-tab icon. All user-manual and Quick start screenshots were re-captured in the new look." },
  { version: "1.95.1", date: "2026-07-01", summary: "Skill page download buttons (the top “Download” button and each version's download button) now explain why a Pointer skill downloads as .tar.gz, right in the tooltip." },
  { version: "1.95.0", date: "2026-07-01", summary: "Administration → Currently online now has an active-users trend chart above the DAU/WAU/MAU counters, with the same 7d/30d/90d/All windows as the Usage page. A background job records each day's active-user count once a day, so this is a real history (unlike the live DAU/WAU/MAU counters) — it starts with a short line right after this ships and grows day by day." },
  { version: "1.94.0", date: "2026-07-01", summary: "Administration → Currently online now shows Daily/Weekly/Monthly Active User counts (distinct users active in the trailing 24 hours, 7 days, and 30 days) right above the live online list, refreshed on the same cycle. These are live counts, not a historical trend." },
  { version: "1.93.1", date: "2026-07-01", summary: "Installed skills: clicking anywhere on a row (not just the title) now opens that skill's page — the Activate/Uninstall buttons and the reactivate-expiry controls still work exactly as before without triggering navigation." },
  { version: "1.93.0", date: "2026-07-01", summary: "“Skills you might like” now only suggests skills you can see and haven't installed yet (a skill you've installed or downloaded — even if later uninstalled — is dropped). If there were related skills but you already have them all, the section shows “You have all related skills.”; if a skill has no related skills you can see at all, the section stays hidden." },
  { version: "1.92.0", date: "2026-07-01", summary: "The Audit log and System log pages now have an “Export CSV” button (platform admins only) that downloads exactly what's currently filtered on screen — same search, action/status, and date range — capped at 50,000 rows newest-first. If the filtered results are larger than that, the download still succeeds with the most recent 50,000 and a notice tells you to narrow the date range for the rest." },
  { version: "1.91.0", date: "2026-07-01", summary: "Administration gains a “Maintenance” card where platform admins can rebuild the “Skills you might like” recommendation index on demand with a “Rebuild now” button — handy right after a burst of installs, instead of waiting for the nightly run. It shows when the index was last rebuilt and how many links it holds, and the action is audited." },
  { version: "1.90.0", date: "2026-07-01", summary: "Skill pages now end with a “Skills you might like” section — up to three other skills most often installed together with the one you're viewing (a co-install signal, refreshed nightly). It only shows skills you're allowed to see, and is hidden for new or rarely-installed skills that don't have enough signal yet." },
  { version: "1.89.2", date: "2026-07-01", summary: "The Overview page's “Installs this month” stat is now “Total installs” — an all-time count of every install across the platform's history, instead of just the current calendar month." },
  { version: "1.89.1", date: "2026-07-01", summary: "Skill detail page: the action buttons (Share, Watch, Download, New version, Mark/Unmark Official, Archive, …) now sit on their own row below the identity chips (@namespace · Official · version · visibility), instead of crowding onto the same line — so a skill with many controls stays readable on desktop." },
  { version: "1.89.0", date: "2026-07-01", summary: "New “Official” badge: platform admins can endorse first-party or sanctioned skills, so you can tell official from experimental at a glance. The badge shows on catalog cards, list rows, the search dropdown, and the skill page (with who marked it and when); a new “Official” catalog filter shows only endorsed skills, and Official acts as a gentle tiebreaker in the default sort. It's an endorsement, not a security claim — every skill is still scanned. Maintainers are notified when their skill is marked Official." },
  { version: "1.88.1", date: "2026-06-30", summary: "Quick start page on mobile: the closing buttons (Got it — go to the catalog, What's new, Installed skills) now each sit on their own full-width line instead of wrapping two-up. Desktop unchanged." },
  { version: "1.88.0", date: "2026-06-30", summary: "New Quick start page — a short, screenshot-driven tour of the essentials (find a skill, open it, install it, manage your installed skills, stay in the loop, and how to contribute). It opens automatically the first time you sign in, and is always available afterwards from the account menu, above What's new." },
  { version: "1.87.0", date: "2026-06-30", summary: "The review queue (Proposals → To review) is now ordered newest-first — the most recent submission sits on top — regardless of which state filters are applied, and it loads in batches of 100 with infinite scroll so it scales to any backlog. The state-filter chips and the To-review tab count now show the real totals across your whole review scope rather than just the rows scrolled into view." },
  { version: "1.86.12", date: "2026-06-30", summary: "Installed skills are now listed alphabetically by skill title (A→Z, case-insensitive) instead of by install date, so a skill is easier to find in a long list. Multiple installs of the same skill are ordered most-recent first." },
  { version: "1.86.11", date: "2026-06-30", summary: "Profile page on mobile: a long display name or email now stays on one line and fades out at the right edge of the profile card instead of overflowing it. The full value is available via the element's tooltip." },
  { version: "1.86.10", date: "2026-06-30", summary: "Usage page on mobile: a skill's tendency sparkline and the install/view stat strips now span the full width of the card — each on its own line, with the four time-window stats spread edge to edge — instead of sitting on the left with empty space to the right. Desktop unchanged." },
  { version: "1.86.9", date: "2026-06-30", summary: "Administration on mobile: in a namespace's role-mapping editor, the “Select Entra group” dropdown (and the member/admin role dropdown) now stay within the card instead of overflowing off the right edge when a group name is long — they shrink to fit and take their own full-width line on narrow screens. Desktop unchanged." },
  { version: "1.86.8", date: "2026-06-30", summary: "Administration → Delete User Info on mobile: a selected user's status tag now sits below their name and email with the clear ✕ moved to the top-right, and the Delete button drops onto its own full-width line below the “replace maintainer” field (the find-user and replace-user fields also each take their own line). Desktop layout is unchanged." },
  { version: "1.86.7", date: "2026-06-30", summary: "User-search result dropdowns now render on top of surrounding cards and sticky headers instead of being painted behind them — fixing the “add a maintainer” search on a skill's page, the “Delete User Info” pick/replace-user search in Administration, and the proposal tag suggestions." },
  { version: "1.86.6", date: "2026-06-30", summary: "Administration on mobile: in a namespace's role-mapping cards, a long group name or group id now stays on one line and fades out at the card's right edge instead of overflowing and being cut off. The full value is available via the element's tooltip." },
  { version: "1.86.5", date: "2026-06-30", summary: "Administration on mobile: the “Create a namespace” form now stacks — the slug and name boxes become equal full-width fields, and the “require review” toggle and Create button each drop to their own line. Role-mapping cards also restack on mobile: the group name, its id, and the role (admin/member) each sit on their own line, with the remove ✕ moved to the top-right. Desktop layout is unchanged." },
  { version: "1.86.4", date: "2026-06-30", summary: "Installed skills: actually pinned the Uninstall/Activate buttons to each row's top-right corner. The previous attempt still let them wrap to a second line because the row wraps (for the reactivate panel) and the title/details column was sized to its content; the column now starts from zero width so the buttons keep their corner at every screen size." },
  { version: "1.86.3", date: "2026-06-30", summary: "Installed skills: fixed the Uninstall/Activate buttons dropping to their own line at the bottom-left of a row on desktop instead of staying pinned to the card's top-right corner. The row's title and details now share one flexible column so the action buttons keep their corner regardless of how wide the details get (this had regressed when the install IP was added). Mobile was unaffected." },
  { version: "1.86.2", date: "2026-06-30", summary: "Catalog list view on mobile: a skill's rating and install count now drop onto their own full-width row at the bottom of each list item, instead of crowding in among the version and harness chips on narrow screens — matching the card view's bottom stats row. No change on desktop." },
  { version: "1.86.1", date: "2026-06-30", summary: "Catalog cards: a skill's rating and install count now sit on their own row at the bottom of the card, divided by a thin line from the harness and category chips above — so the popularity stats read consistently across cards instead of wrapping in among the chips." },
  { version: "1.86.0", date: "2026-06-30", summary: "Install counts are now per unique user, so the number can't be inflated by re-installing. A skill's install total counts each person at most once (their first install ever — re-clones for updates, and new versions, don't add to it), and a first download counts the same way and shares that tally. The contributor leaderboard follows suit: a maintainer earns at most one credit per unique adopter of their skill, and installing a skill you maintain yourself earns nothing. Activity charts and the monthly total still count every clone. Note: existing install totals were recomputed down to unique-user counts, so popularity numbers may drop." },
  { version: "1.85.0", date: "2026-06-30", summary: "Installed skills: each install now shows the client IP it was first made from (next to the git client and install date), so you can tell where a skill was pulled to. The IP is captured once on the first clone and is visible only to you on your own Installed page. For it to be the real client address rather than your reverse proxy, set the new TRUST_PROXY env var on the worker (see the deployment manual / .env.example); until then it shows nothing." },
  { version: "1.84.1", date: "2026-06-29", summary: "Skill detail page: the SKILL.md panel now starts collapsed to about the height of the Install box, with a fade at the bottom and a “Show more” button to expand the full contents (and “Show less” to re-collapse). Short SKILL.md files that already fit show in full with no button." },
  { version: "1.84.0", date: "2026-06-29", summary: "User avatars now appear for people who haven't signed in yet. Previously a profile photo was only captured when that person logged into skilly themselves, so freshly SCIM-synced users showed only initials — including in the maintainer search on a skill's page. The Entra reconciliation now also back-fills each synced user's profile photo from Microsoft Graph (where one exists and the app has photo-read permission), and the maintainer “add” search results now show the avatar bubble next to each match. Avatars a user set via their own sign-in are never overwritten." },
  { version: "1.83.2", date: "2026-06-29", summary: "Fixed the top-bar search box keeping its text (and popping the “See all results in catalog” dropdown) after you leave the catalog. Navigating to another page now clears the box; arriving on the catalog still seeds it from the active ?q= filter." },
  { version: "1.83.1", date: "2026-06-29", summary: "Administration → namespaces: the “Maintainer contact” field now has a user-search typeahead — start typing a name or email and pick a user to fill in their email — like the maintainer search on a skill's page. It's still free-text, so you can also enter a shared mailbox or distribution list." },
  { version: "1.83.0", date: "2026-06-29", summary: "Maximum upload size: added a 200 MB option (between 100 MB and 1 GB) and made 200 MB the new default — so the full set is 100 KB / 1 MB / 10 MB / 50 MB / 100 MB / 200 MB / 1 GB. The new default only applies where an admin hasn't set a specific limit; existing limits are unchanged." },
  { version: "1.82.2", date: "2026-06-29", summary: "The Proposals page “My submissions” tab now opens with no state filter selected — showing all your submissions across every state — instead of defaulting to “Changes requested”. (The To review tab still opens to the open states.)" },
  { version: "1.82.1", date: "2026-06-29", summary: "Leaderboard on mobile: the per-row “Skills” and “Reach out” buttons now drop onto their own full-width line below the rank, avatar, name, and installs, instead of crowding that row on narrow screens." },
  { version: "1.82.0", date: "2026-06-29", summary: "The leaderboard rows now have two actions. “Skills” opens the catalog filtered to the skills that person maintains (under a dismissible “Skills maintained by <name>” banner, and only skills you're allowed to see); on your own row it opens your “My Skills” view. “Reach out” starts a one-to-one chat with that person — hidden on your own row, since you can't message yourself." },
  { version: "1.81.0", date: "2026-06-29", summary: "The default maximum upload size for hosted-skill bundles is now 50 MB (was 10 MB), and the Administration size picker gains 50 MB and 1 GB options — so the full set is 100 KB / 1 MB / 10 MB / 50 MB / 100 MB / 1 GB. Crucially, the chosen limit is now honored at every stage (upload, publishing, pointer mirroring, scanning, and download/preview) — previously bundles over 10 MB were accepted at upload but then failed to publish because later steps had their own lower caps. The new default only applies where an admin hasn't set a specific limit; existing limits are unchanged. Note: very large uploads (100 MB / 1 GB) need ClamAV's stream limit and web/worker memory raised — see the deployment manual." },
  { version: "1.80.0", date: "2026-06-29", summary: "The Review queue nav badge is now a combined 1–9+ count of everything needing you on the Proposals page since you last looked: proposals awaiting your review (if you're a reviewer) plus your own proposals a reviewer sent back with “changes requested” (if you're a proposer). So a pure proposer gets a badge when a skill they proposed needs changes, and reviewers get re-badged when a proposer resubmits. It clears when you open the Proposals page. Also: the To review tab now opens with all three open states selected (Proposed, Under review, Changes requested) instead of only Proposed." },
  { version: "1.79.0", date: "2026-06-29", summary: "Administration now shows an “Identity sync (SCIM)” panel above the role-mapping editors: how many Entra groups and users have synced, and when groups last synced. Since the group → role pickers can only list groups Entra has provisioned over SCIM, an empty picker is no longer a mystery — when no groups are present the panel explains the likely cause, distinguishing “users are syncing but Group provisioning is off” (assign your groups to the Enterprise app and include groups in the provisioning scope) from “nothing has synced yet” (provisioning off, or wrong SCIM URL/token)." },
  { version: "1.78.0", date: "2026-06-29", summary: "Administration gains an “Install URL expiry” setting (platform admins): how far in the future a user may set an install command's expiry date, as a whole number of calendar months (1–120, default 12) — replacing the previous fixed one-year limit. It bounds the date picker when minting or extending an install and is enforced server-side; the “Never” option is unaffected, and lowering the limit only applies to newly minted install URLs, never ones already issued." },
  { version: "1.77.0", date: "2026-06-29", summary: "Platform admins now get a “Retry mirroring” button on a Pointer/external skill whose mirror failed after 5 attempts. Clicking it re-arms the mirror for 5 fresh attempts against the same source — handy after a transient upstream or network fault (a genuinely wrong ref or URL still needs a new version). The action is audited." },
  { version: "1.76.1", date: "2026-06-29", summary: "Fixed Pointer (external git) skills failing to publish with “Mirroring failed … server certificate verification failed (CAfile: none)”. The worker image was built without a CA certificate bundle (a side effect of a minimal install), so it couldn't verify HTTPS certificates when cloning external repos like github.com. CA certificates are now installed in both the worker and web images. Rebuild and redeploy the images to pick up the fix; affected skills can then be re-proposed (or will mirror on the next refresh)." },
  { version: "1.76.0", date: "2026-06-29", summary: "Proposals page: it now has two tabs — “My submissions” (everyone) and “To review” (reviewers). My submissions lists every skill you've proposed, filterable by state just like the review queue, so you can always find your own work. And when a reviewer requests changes, you can now revise the proposal in place and resubmit it: edit the description, categories, usage and — for a brand-new skill — the title, tool/harness and visibility, change the version, and replace the files (upload a new bundle, or edit the pointer repo/ref/folder). Changed files and pointers are re-scanned and re-checked for duplicates, and resubmitting puts the proposal back in front of the reviewers automatically." },
  { version: "1.75.1", date: "2026-06-29", summary: "The catalog's “My Skills” filter now shows the skills you maintain (you're an explicit maintainer of), instead of the skills you originally proposed. Being a namespace admin doesn't auto-include every skill in that namespace — only skills you've been named a maintainer of." },
  { version: "1.75.0", date: "2026-06-29", summary: "The contributor leaderboard now credits a skill's installs to its current maintainers, not the original proposer. Each install counts once for every explicit maintainer of the skill at the moment it was installed — so if a skill has three maintainers, an install gives +1 to each of the three. Changing a skill's maintainers only affects future installs: people keep the credit they earned while they were maintainers, and newly added maintainers start earning from when they join (namespace admins aren't auto-credited — they have to be added as an explicit maintainer). Existing installs were backfilled to each skill's original proposer so the board stays continuous. When a user is deleted (Delete User Info), their leaderboard credit is removed and they no longer appear — the installs themselves still count for the skill's other maintainers." },
  { version: "1.74.1", date: "2026-06-29", summary: "Smart polling for chat got a small tweak: opening the messages menu (clicking the topbar messages button) now drops the conversation-list refresh straight back to the fastest interval (7s by default), so the moment you open chat it's at its most responsive. As before, the list eases off through the larger intervals while nothing's happening and holds at the slowest (53s by default) until a new message, a reply you send, or opening the menu brings it back to the floor." },
  { version: "1.74.0", date: "2026-06-28", summary: "Search now behaves differently in two places. The top-bar search dropdown shows the top 5 matches with a “See all results in catalog →” footer, and opens from 2 characters. On the Catalog page the dropdown is replaced by live filtering — typing narrows the cards/rows in place and re-orders them as you type, just like picking a category or tool, and clearing it restores the full list. Both surfaces now match the same way: substring matching across title, slug, description, tags and usage (so partial words match), with name matches shown first, then the most-installed. (Full-text relevance ranking is traded for this consistent, responsive matching.)" },
  { version: "1.73.0", date: "2026-06-28", summary: "In-app chat now uses “smart polling”. An open conversation refreshes at a floor interval (7s by default), and the message-list refresh starts there too, then eases off through larger intervals while nothing's happening — snapping straight back to the floor the moment a new message arrives or you send a reply. The cadence is a new Administration setting (“Chat refresh cadence”): a comma-separated set of seconds, defaulting to the primes 7, 11, 17, 19, 29, 41, 53 so the polls rarely line up with other requests. Changes take effect on each client's next page load. No WebSockets, so it works behind any corporate proxy." },
  { version: "1.72.1", date: "2026-06-19", summary: "When proposing a Pointer skill, the Pinned ref field now defaults to “main” (the usual default branch) instead of the proposed version — so the common case (a repo with a main branch and no version tag) works without editing. If the repo has no main, the form warns you to pick an existing branch or tag." },
  { version: "1.72.0", date: "2026-06-19", summary: "When you propose a new version of a skill, the Description is now editable (pre-filled with the skill's current description), alongside Categories. Accepting the version updates the skill's description to match — so you can revise a skill's description as part of a re-version, instead of it being read-only." },
  { version: "1.71.0", date: "2026-06-19", summary: "Proposing skills got two fixes. (1) Pointer skills: the pinned ref defaults to the version, but if that ref doesn't exist in the external repo, the form now auto-selects the repo's “main” branch when it has one — so you no longer get a dead-end “1.0.0 isn't a branch or tag” error on a repo that just uses main. You're only warned to pick a ref if “main” is also missing. (2) When you propose a new version of a skill, Categories are now editable (pre-filled with the skill's current ones) instead of read-only — accepting the version updates the skill's categories to match, so you can re-categorize a skill on a re-version." },
  { version: "1.70.0", date: "2026-06-19", summary: "Skill detail page: the Download button now gives you back the original file that was uploaded in the proposal, with its original extension — a skill uploaded as a .skill downloads as a .skill, a .zip as a .zip, a .tar.gz as a .tar.gz — instead of always re-packing to .zip. Each version's button shows the right extension. Also, your first download of a skill now counts toward its install total (just like an install), but is never listed among your Installed skills; repeat downloads don't double-count." },
  { version: "1.69.0", date: "2026-06-18", summary: "Administration → Delete User Info: the “find a user” and “replace maintainer” search results (and the selected user) now show the user's avatar and an Enabled/Disabled status chip alongside their name and email. And when a user is deleted, their messages and review comments now show their former email followed by “ - Deleted” (e.g. “alice@corp.com - Deleted”) instead of a generic “Deleted User”, so deleted authors stay identifiable in threads." },
  { version: "1.68.0", date: "2026-06-18", summary: "Skill maintainers: the maintainer list on a skill's page is now visible to anyone who can see the skill (not just admins), read-only, with a “Reach out” button to message a maintainer. Adding and removing maintainers is now open to a skill's own maintainers too — a platform admin, the namespace's admins, or any of the skill's maintainers can add or remove an explicit maintainer (previously a plain maintainer could only remove themselves). Everyone else just sees and reaches out." },
  { version: "1.67.0", date: "2026-06-18", summary: "Security: restored the full database guard on published skill versions. A regression had left a version's stored artifact location, external provenance (origin URL/subdir), and prerelease flag editable after publish — so a bug or compromised process could repoint a version's bytes or origin while keeping the recorded checksum. The guard now again pins the complete immutable content set on update (only yank/restore status and the publish flag may change), while keeping the platform-admin permanent-delete path intact." },
  { version: "1.66.0", date: "2026-06-17", summary: "A skill's detail page no longer offers an install command until its git repository is actually built. A just-published version is live immediately but its repo is synthesized by a background sweep (within ~a minute); installing before then would fail to clone. The page now shows a “Publishing…” state until the repo is ready, the version picker lists only installable versions, and the install endpoint refuses to mint a command for a not-yet-published version." },
  { version: "1.65.1", date: "2026-06-17", summary: "Catalog: the toolbar (Archived toggle, sort, view) now stays visible for admins/maintainers even when the default list is empty — so when every skill is archived you can still toggle Archived to see them, instead of being stuck on an empty state with no controls." },
  { version: "1.65.0", date: "2026-06-17", summary: "Fixed “No skills found” on install: skill repos are now synthesized with SKILL.md at the repository root, the layout `npx skills add` actually reads for a single-skill repo. A recent change had wrapped files in a `<slug>/` subdirectory — a location the tool doesn't scan — so freshly published skills cloned but showed no skill. Existing skills synthesized under the subdirectory need to be re-synthesized to pick up the root layout." },
  { version: "1.64.0", date: "2026-06-17", summary: "Hardened the git-repo self-heal so installs stop failing on partially-synthesized skills. The sweep now reconciles each published skill's repo against the database — re-creating any missing version tag (which caused pinned installs to fail with “Remote branch vX.Y.Z not found”) and repointing the default branch at the latest stable version (a missing/stale default branch made “latest” installs clone empty) — instead of only checking that the repo had any content at all." },
  { version: "1.63.0", date: "2026-06-17", summary: "Sign-in now self-heals a mis-provisioned identity: if SCIM stored a user keyed on the wrong Entra attribute (Entra's default maps SCIM externalId to mailNickname, not the objectId the login oid claim uses), the user could never log in. On sign-in, skilly now relinks the account matched by email to the real Entra objectId, so they get in. The correct fix is still to map externalId → objectId in Entra (deployment manual updated)." },
  { version: "1.62.0", date: "2026-06-17", summary: "SCIM DELETE /Users/:id (Entra removing a user) now performs the full GDPR erasure — the same as the admin “Delete User Info” flow but with no maintainer transfer — instead of just deactivating. A reversible disable (PATCH active:false) still just deactivates + revokes tokens. The erasure is idempotent and audit-logged." },
  { version: "1.61.0", date: "2026-06-17", summary: "Administration gains a “Delete User Info” section (platform admins only): search a user, optionally pick a “Replace maintainer to” user, and after a typed confirmation erase their personal info (GDPR). Their skills are kept; they're removed as a maintainer (their maintained skills transfer to the replacement where possible); their messages and review comments become “Deleted User”. The account is detached from Entra, so the person can return later as a fresh account." },
  { version: "1.60.1", date: "2026-06-17", summary: "Propose form: the Pointer (external git) tab is now first and selected by default for a new proposal (Hosted upload is the second tab)." },
  { version: "1.60.0", date: "2026-06-17", summary: "Signing out now clears all of skilly's auth cookies from your browser — including the httpOnly CSRF and any leftover login cookies that a normal sign-out leaves behind — then returns you to the public home." },
  { version: "1.59.2", date: "2026-06-17", summary: "Clicking Install now auto-copies the generated command to your clipboard with an “✓ Install command copied” toast; clicking the command field shows the same toast." },
  { version: "1.59.1", date: "2026-06-17", summary: "New users now default to the light theme instead of following the operating system's dark-mode setting. Switching to dark via the toggle still sticks." },
  { version: "1.59.0", date: "2026-06-17", summary: "Install command hygiene: on a skill's detail page, changing the version or expiry now hides the previously generated command (and its “pinned … · expires …” caption) until you click Install again, since that command no longer matches your selection. And generating a new command now deletes your earlier unclaimed install tokens for that skill (ones never used by npx skills), so stale valid keys don't accumulate." },
  { version: "1.58.4", date: "2026-06-17", summary: "Propose form: the source panel now renders directly under its tab — the SKILL.md bundle upload in the Hosted tab and the install-command/git fields in the Pointer tab — instead of at the bottom of the form, with the descriptive fields following." },
  { version: "1.58.3", date: "2026-06-17", summary: "Propose form: the Hosted upload / Pointer (external git) tab strip now sits at the top of the form, and the “Paste an install command” box moved into the Pointer tab (it's pointer-specific) instead of always showing at the top." },
  { version: "1.58.2", date: "2026-06-17", summary: "Propose form: the Version field now sits on its own row below Tool / harness instead of beside it, fixing the misalignment introduced by the new tool picker." },
  { version: "1.58.1", date: "2026-06-17", summary: "Header search now shows a “Nothing found” bubble when a query matches no skills, so it's clear the search actually ran (it appears only after the lookup returns empty, not while you're still typing)." },
  { version: "1.58.0", date: "2026-06-17", summary: "Tool/harness is now a closed, searchable picker of supported coding agents (Claude Code, Cursor, Gemini CLI, …) — pick one and the generated install command appends “--agent <slug>”; the default “Generic” adds no flag. Labels are shown everywhere (catalog, usage, facets), pasting an install command with “--agent” preselects the tool, and existing values not in the list still work (no flag) until changed." },
  { version: "1.57.1", date: "2026-06-17", summary: "Skill detail page: the heading now shows the skill's title, with the slug in smaller text just below it (previously the slug was shown as the heading)." },
  { version: "1.57.0", date: "2026-06-17", summary: "Deleting a skill now also deletes the review-discussion threads of its proposals (and their message alerts), instead of leaving them behind as broken “@null/?” conversations in the messages menu. A one-time cleanup removes any such orphaned threads that already existed, and stale proposal threads are now hidden defensively even if one slips through." },
  { version: "1.56.0", date: "2026-06-17", summary: "Administration gains a “Currently online” section (platform admins only): the users active in the last 5 minutes, shown as maintainer-style cards with a “Reach out” direct-message button. It has a live count, a name/email search box, and infinite scroll (100 at a time), and refreshes every 60s. Presence is derived from a new per-user last-seen timestamp stamped on authenticated activity." },
  { version: "1.55.1", date: "2026-06-17", summary: "Fixed a hosted skill that installed as empty (“No skills found” even though it published): if repo synthesis was interrupted after creating the bare repo but before writing the version tag (e.g. a brief object-storage outage mid-sweep), the half-created empty repo was treated as “provisioned” and never healed. A repo now counts as provisioned only when it actually has a version tag — empty repos are re-synthesized by the self-heal sweep, and the git server returns a clear “not provisioned” instead of serving an empty clone." },
  { version: "1.55.0", date: "2026-06-16", summary: "Pointer (external-git) proposals are now verified at submit time: if the repo/ref/folder doesn't actually contain a SKILL.md, the proposal is rejected immediately with a clear message — instead of being accepted and then silently failing to mirror later." },
  { version: "1.54.0", date: "2026-06-16", summary: "Audit log gains a search box (action, target, namespace, actor) like the System log, and both pages now have a From/To date-range calendar filter and a “✕ clear filters” button. The audit default is unchanged (newest 100 + infinite scroll); search/dates narrow on top." },
  { version: "1.53.2", date: "2026-06-16", summary: "Maintainer cards: on mobile the role tag + Reach out now wrap to a row below the avatar/name, with the remove (✕) button vertically centered. Removing a maintainer is now limited (UI and API) to the maintainer themselves, a namespace admin, or a platform admin — a plain maintainer can only remove themselves." },
  { version: "1.53.1", date: "2026-06-16", summary: "Mobile review page: the Files browser now stacks the text-file preview below the file tree (instead of beside it, where it cropped off-screen), and the chat emoji button + picker no longer clip emoji at the bottom." },
  { version: "1.53.0", date: "2026-06-16", summary: "Duplicate detection now also covers new-version proposals: uploading a hosted bundle whose contents are byte-identical to a different existing skill is blocked with the same “already in the catalog as …” message (the skill you're versioning is excluded, so legitimately re-versioning it still works)." },
  { version: "1.52.6", date: "2026-06-16", summary: "Propose form: when a submission is blocked because the skill already exists, the page now smooth-scrolls to the “propose a new version instead” banner and pulses it, so the required next step is unmissable." },
  { version: "1.52.5", date: "2026-06-16", summary: "Propose form: you can now drag a skill bundle anywhere on the page (not just onto the upload box) — a full-page “Drop to upload” overlay appears and the file lands in the upload box (switching to Hosted if needed). Dropping a file no longer risks the browser navigating away from the page." },
  { version: "1.52.4", date: "2026-06-16", summary: "Hosted upload now fails fast and clearly when object storage is unreachable: instead of a ~15s hang and a generic 500, it returns “couldn’t store the bundle — object storage is unavailable”. (Also wired the web/worker containers to wait for object storage at startup.)" },
  { version: "1.52.3", date: "2026-06-16", summary: "Propose form: a failed hosted-bundle upload now leads with the exact validation problems (e.g. “no top-level SKILL.md”, “SKILL.md name must match the slug”, “disallowed file type”, “exceeds size limit”) instead of a generic “Upload/validation failed”." },
  { version: "1.52.2", date: "2026-06-16", summary: "Propose form: uploading a bundle now pre-fills an empty Skill slug from the filename (extension dropped, slugified — “case-study-creator.skill” → “case-study-creator”) and an empty Title from that slug. Neither overwrites a value you've already entered." },
  { version: "1.52.1", date: "2026-06-16", summary: "Propose form: leaving the Skill slug field auto-fills an empty Title from the slug (separators → spaces, each word capitalized — e.g. “case-study-creator” → “Case Study Creator”). It never overwrites a title you've already typed." },
  { version: "1.52.0", date: "2026-06-16", summary: "Admins can now set the maximum hosted-skill upload size (Administration → Maximum upload size: 100 KB / 1 MB / 10 MB / 100 MB, default 10 MB). The limit is shown under the upload box on the propose form, and a bundle larger than it is rejected with “the bundle is bigger than the allowed size of X MB”." },
  { version: "1.51.4", date: "2026-06-16", summary: "Bundle upload is now resilient: the duplicate-detection pre-check is advisory and can no longer fail an otherwise-valid upload, and the upload endpoint's errors are captured in the System log so a server-side failure shows its real cause instead of a generic “Upload/validation failed”." },
  { version: "1.51.3", date: "2026-06-16", summary: "Propose form: a rejected bundle upload now explains why — the validation details (e.g. “SKILL.md name must match the skill slug”, a disallowed file type, or a size overflow) are shown instead of a bare “invalid bundle”." },
  { version: "1.51.2", date: "2026-06-16", summary: "Uploading a .skill bundle now extracts reliably: when the archive's magic bytes don't sniff cleanly, the .skill (and .zip) extension is honored and the file is read as a zip, instead of failing with “unsupported archive”." },
  { version: "1.51.1", date: "2026-06-16", summary: "Propose form: the Pinned ref field now offers an autocomplete dropdown of the upstream repo's real branches and tags — available when proposing a new version, the same as when proposing a skill for the first time." },
  { version: "1.51.0", date: "2026-06-16", summary: "Duplicate-skill detection: proposing a skill that already exists — a pointer to the same repo/folder under the same slug, or a byte-identical upload (packaging-independent) — now redirects you to propose a new version of it, carrying over the source you already provided. Admins choose hard-block or soft-warn (Administration → Duplicate proposals); reviewers are alerted on the review page either way." },
  { version: "1.50.4", date: "2026-06-15", summary: "Sidebar nav: “Propose a skill” now sits above “Review queue”." },
  { version: "1.50.3", date: "2026-06-15", summary: "When a user has neither a display name nor an email on record, messages and discussions now show “Unknown user” instead of a blank or a raw object id." },
  { version: "1.50.2", date: "2026-06-15", summary: "Maintainer names/search no longer fall back to Entra object ids: the maintainers list and picker now show a user's email when their name is missing, the search matches name+email, and reconciliation no longer overwrites a user's email with a blank when Graph omits it (same protection the display name already had)." },
  { version: "1.50.1", date: "2026-06-15", summary: "Fixed users showing as their Entra object id instead of their name in messages/discussions: reconciliation no longer falls back to the object id (or overwrites a real name with a blank), and the messaging UI now shows a user's email rather than a raw id whenever a name is missing." },
  { version: "1.50.0", date: "2026-06-15", summary: "The topbar messages dropdown now loads the 100 most recent conversations and fetches older ones with infinite scroll; the unread badge counts all conversations regardless of how many are loaded." },
  { version: "1.49.7", date: "2026-06-15", summary: "Admin: saving a namespace's Maintainer contact now shows a “✓ Saved” confirmation (and keeps the field in sync) so it's clear the change took — it was saving silently before." },
  { version: "1.49.6", date: "2026-06-15", summary: "Signed-out visitors to a members-only page (catalog, propose, etc.) are now sent to the public landing instead of seeing a Sign in button in the page body; sign-in stays in the sidebar." },
  { version: "1.49.5", date: "2026-06-15", summary: "A self-thread (reaching out to yourself, used for dev testing) now shows your own name and avatar in the messages list and header instead of a bare “Direct message”." },
  { version: "1.49.4", date: "2026-06-15", summary: "The messages dropdown's conversation list now shows each direct message's other-person avatar bubble and name (not just in the open thread)." },
  { version: "1.49.3", date: "2026-06-15", summary: "A direct-message thread now shows who you're talking to — their avatar bubble and name in the header — instead of a generic “Direct message” label." },
  { version: "1.49.2", date: "2026-06-15", summary: "Dev-only: under passwordless dev sign-in, the maintainer “Reach out” button also appears on your own card (opening a self-thread) so a solo developer can exercise messaging without a second account. No effect in production." },
  { version: "1.49.1", date: "2026-06-15", summary: "Signed-out pages no longer show the wordy “Sign in required — this page is available to signed-in members” wall; they show just a quiet Sign in button." },
  { version: "1.49.0", date: "2026-06-15", summary: "Review page: a Files browser for uploaded skill bundles — see the whole directory tree, read any text file inline, and download the rest, so reviewers can inspect every file before approving (pointer skills still link out to their upstream repo)." },
  { version: "1.48.0", date: "2026-06-15", summary: "System log alerts: platform admins now get a coalesced notification when new error events appear, and the System log sidebar link shows a 1–9+ badge of events since they last opened it (cleared on visit)." },
  { version: "1.47.1", date: "2026-06-15", summary: "System log now reliably captures server errors that routes throw (not just the errors they return), recording them in the route's own context with the actual message — and the Usage and Leaderboard endpoints are now covered, so 500s there show up in the log." },
  { version: "1.47.0", date: "2026-06-15", summary: "New System log (platform admins only, under Audit log): the HTTP errors the platform returned to users — server faults plus the meaningful 403/409/422/429 — with who hit them, a search bar, status filters, and infinite scroll. 401s and API 404 polling noise are excluded; events are kept 90 days." },
  { version: "1.46.1", date: "2026-06-15", summary: "Unread messages and notifications now glow in the theme accent — the topbar badges and the per-item unread dots — so they catch the eye (respects reduced-motion)." },
  { version: "1.46.0", date: "2026-06-15", summary: "Messages menu now shows each thread's last-message time and sorts newest-first; expanding a skill on the Usage page animates open; and the Usage skill list loads 100 at a time with infinite scroll (no longer capped at 100)." },
  { version: "1.45.0", date: "2026-06-15", summary: "Chart range memory: the 7d/30d/90d/All choice is now remembered across visits — one window for the per-skill charts (Usage breakdowns and the skill-detail chart) and one for the Usage platform totals." },
  { version: "1.44.2", date: "2026-06-15", summary: "Fixed the chat emoji picker's rightmost column spilling outside its popup so every emoji now sits inside the box." },
  { version: "1.44.1", date: "2026-06-15", summary: "Mobile menu: the drawer's close button now sits in a row with the brand and pushes the 'registry' label left instead of overlapping it." },
  { version: "1.44.0", date: "2026-06-15", summary: "Reach out to a skill's maintainers: a Reach out button on each maintainer card starts a direct chat that opens in the messages menu." },
  { version: "1.43.5", date: "2026-06-15", summary: "Fixed the chat emoji button's glyph being clipped at the bottom in the composer." },
  { version: "1.43.4", date: "2026-06-15", summary: "On mobile, the messages panel now opens as a full-screen sheet with a close button instead of an anchored dropdown that could spill off-screen." },
  { version: "1.43.3", date: "2026-06-15", summary: "Added a styled close (✕) button to the mobile navigation drawer." },
  { version: "1.43.2", date: "2026-06-15", summary: "Fixed the messages icon jumping to the left on mobile and its dropdown opening off-screen — it now stays beside the bell with the chat panel on-screen." },
  { version: "1.43.1", date: "2026-06-15", summary: "Review queue now shows who proposed each skill and when, and sorts oldest-first so the longest-waiting proposal sits on top." },
  { version: "1.43.0", date: "2026-06-15", summary: "Messaging: a submitter card and a built-in chat on the review page (submitter, reviewers and maintainers), a messages icon left of the bell with an inline chat + unread badge, and message alerts in your notifications. Emoji supported." },
  { version: "1.42.0", date: "2026-06-15", summary: "Review page: the Security scan section now has an expandable Anti-virus (ClamAV) panel showing the exact per-file engine result, even when nothing is flagged." },
  { version: "1.41.1", date: "2026-06-15", summary: "Overview page now shows the key-based install command (required even for public skills) and explains expirations and pinned vs. latest versions." },
  { version: "1.41.0", date: "2026-06-15", summary: "Added this What's new page (linked in the account menu) — a chronological log of every release." },
  { version: "1.40.0", date: "2026-06-15", summary: "Unified every range filter on the Usage page to 7d / 30d / 90d / All, styled as the same single-piece toggle used by the skill-detail chart." },
  { version: "1.39.0", date: "2026-06-15", summary: "Pointer-skill proposals are now security-scanned before review, so reviewers see findings before accepting (was scanned only on publish)." },
  { version: "1.38.0", date: "2026-06-15", summary: "The per-skill chart in Usage now follows the viewers/installers window so both show the same period; fixed the tokenless-installs box border." },
  { version: "1.37.0", date: "2026-06-14", summary: "The installs & views chart on a skill page is now visible to anyone who can view the skill (named viewer/installer breakdown stays owner-only)." },
  { version: "1.36.0", date: "2026-06-14", summary: "Added an installs & views trend chart to the skill detail page, plus an all-time range on the Usage dashboard." },
  { version: "1.34.0", date: "2026-06-14", summary: "The catalog “new” tag now marks skills that are new to you since your last visit, instead of everything updated in the last 30 days." },
  { version: "1.33.4", date: "2026-06-14", summary: "Clicking Install with an unresolved expiry date now explains why no install command was generated." },
  { version: "1.33.3", date: "2026-06-14", summary: "Propose page: visibility is derived from the chosen namespace, and Categories moved directly below the title." },
  { version: "1.33.1", date: "2026-06-14", summary: "Install-command generation is blocked until an expiry date (or “Never”) is chosen." },
  { version: "1.33.0", date: "2026-06-14", summary: "Upgraded to the latest stable frameworks: Next 16, React 19, Express 5, and TypeScript 6." },
  { version: "1.32.0", date: "2026-06-14", summary: "Database workflow optimizations: a single-round-trip install recorder and new foreign-key indexes." },
  { version: "1.31.0", date: "2026-06-14", summary: "Reusable, revocable install tokens and a new Installed Skills page; removed the old CI/PAT tokens." },
  { version: "1.30.1", date: "2026-06-14", summary: "Fixed the leaderboard opt-in not being reflected in both the 30-day and all-time windows." },
  { version: "1.30.0", date: "2026-06-14", summary: "The propose form pre-checks the pinned pointer ref against the upstream repo and offers a quick-pick of real refs." },
  { version: "1.29.0", date: "2026-06-14", summary: "Per-page Enter shortcuts, and the catalog now remembers your view, filters, and sort across visits." },
  { version: "1.27.0", date: "2026-06-14", summary: "Indexed the most-frequent previously-unindexed queries for faster hot paths." },
  { version: "1.26.0", date: "2026-06-13", summary: "Performance pass: more indexes, RBAC/response caching, and client bundle splitting." },
  { version: "1.25.0", date: "2026-06-13", summary: "Added a sidebar scroll hint and a star-framed “new” tag." },
  { version: "1.24.0", date: "2026-06-13", summary: "Pinned the “new” tag to the card/row edge and made submit errors scroll into view and flash." },
  { version: "1.23.0", date: "2026-06-13", summary: "Added a catalog “new” badge for recently updated skills." },
  { version: "1.22.0", date: "2026-06-13", summary: "Nav badges showing new-since-last-viewed counts on Catalog and the Review queue." },
  { version: "1.21.1", date: "2026-06-13", summary: "Matched the profile leaderboard toggle to the date-format toggle styling." },
  { version: "1.21.0", date: "2026-06-13", summary: "Added a Profile page, audit-log trimming, and a contributor leaderboard." },
  { version: "1.18.0", date: "2026-06-13", summary: "Capped notification history at the latest 1000 per user." },
  { version: "1.17.0", date: "2026-06-13", summary: "Platform admins can now permanently delete an archived skill and all its data." },
  { version: "1.16.0", date: "2026-06-13", summary: "Multi-CLI install-command parsing, an animated paste hint, and a logged-out navigation experience." },
  { version: "1.15.4", date: "2026-06-13", summary: "The namespace selector now lists the global namespace first." },
  { version: "1.15.3", date: "2026-06-13", summary: "Propose form: the namespace is now a themed select, matching the visibility control." },
  { version: "1.15.2", date: "2026-06-13", summary: "Stricter namespace picker and a themed visibility select on the propose form." },
  { version: "1.15.0", date: "2026-06-13", summary: "Propose form: drag-and-drop bundle upload, source tabs, and a namespace combobox." },
  { version: "1.13.3", date: "2026-06-12", summary: "Blocked restricted-visibility skills from living in the global namespace." },
  { version: "1.13.1", date: "2026-06-12", summary: "Added a Share button to the skill detail page." },
  { version: "1.13.0", date: "2026-06-12", summary: "Notifications now show skill names, and added an EU/US date-format setting." },
  { version: "1.12.0", date: "2026-06-12", summary: "Catalog, usage, and notifications UX batch, plus watcher counts." },
  { version: "1.7.1", date: "2026-06-12", summary: "Pointer mirror resilience, a catalog source filter, and review-queue & markdown UX improvements." },
  { version: "1.4.0", date: "2026-06-12", summary: "Search over usage examples, markdown for description/usage, pending-mirror status, and theming." },
  { version: "1.0.0", date: "2026-06-12", summary: "Initial release: governed SKILL.md registry with propose/review/publish, the authenticated git install gateway, Entra identity, and maintainer avatars." },
];
