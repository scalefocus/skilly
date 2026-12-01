// Quick start content — a short, screenshot-driven onboarding for new (consumer) users: the
// curated "first 10 minutes", not a replacement for the full user manual (built ad-hoc, outside
// this repo). Screenshots are served from packages/web/public/quickstart/ (captured and synced
// by e2e/shots.mjs). SKILLY_SPEC.md §8.
export interface QuickStartStep {
  /** `achievements` is the one conditional card: the page drops it while the platform toggle
   *  `achievementsEnabled` is off or still unknown (§23 / §31.5). Every other kind is static. */
  kind: "intro" | "step" | "prereq" | "contribute" | "achievements" | "closing";
  /** Step number shown in the rail (steps only). */
  n?: number;
  title: string;
  lead: string;
  /** Optional supporting bullets. */
  points?: string[];
  /** Optional command shown in a mono block (the install step). */
  code?: string;
  /** Optional external links (e.g. official installer downloads) shown as buttons below the card. */
  links?: { label: string; href: string }[];
  /** Optional in-app links (same-tab Next `Link`s to skilly pages) shown as buttons below the card.
   *  Kept separate from `links` so an external new-tab anchor and an internal route can't be confused. */
  internalLinks?: { label: string; href: string }[];
  /** Screenshot served from /quickstart/<file> (omit for intro/closing). */
  image?: string;
  alt?: string;
}

export const QUICK_START: QuickStartStep[] = [
  {
    kind: "intro",
    title: "Welcome to skilly",
    lead:
      "skilly is your organization's registry for agent skills — the SKILL.md packages that teach a coding agent how to do a task. This is the 10-minute tour: how to find a skill, install it into your agent — or add a whole marketplace, or connect over MCP — and keep it up to date. You can reopen this page any time from the account menu.",
  },
  {
    kind: "prereq",
    title: "If you're new to the AI skill game",
    lead:
      "Skills run on your own machine, not on skilly's servers. Before you install your first one, make sure three free tools are set up locally: Node.js (needed to run the npx skills add command in Step 3), Git (that command clones a git repository behind the scenes — Node.js runs it, Git is what actually fetches the skill's files), and Python (many skills — including several in this very catalog — run Python scripts when you use them). Node.js and Python take a few minutes to install; macOS and Linux usually already have Git.",
    points: [
      "Download the installer for your operating system — Windows, macOS, or Linux — using the links below. On Windows, choose the 64-bit (x64) version unless you know you need 32-bit.",
      "macOS and Linux typically already have Git (or install it with one prompt / your package manager), so that button mainly matters for Windows users, or the rare machine where it's missing.",
      "Run the downloaded installer and follow the prompts. On Windows, tick “Add python.exe to PATH” during the Python install so it works from the command line.",
      "Open a command line to check the install worked. Windows: press the Windows key, type “cmd” or “PowerShell”, and press Enter (or search “Windows Terminal”). macOS: press Cmd+Space, type “Terminal”, and press Enter (or find it in Applications → Utilities). Linux: open your terminal app from the applications menu (often Ctrl+Alt+T).",
      "Type the commands below and press Enter after each — each should print a version number. If nothing prints, close and reopen your terminal, or reinstall and make sure “Add to PATH” was checked.",
    ],
    code: "node -v\ngit --version\npython --version   (macOS/Linux: python3 --version)",
    links: [
      { label: "Download Node.js ↗", href: "https://nodejs.org/" },
      { label: "Download Git ↗", href: "https://git-scm.com/downloads" },
      { label: "Download Python ↗", href: "https://www.python.org/downloads/" },
    ],
  },
  {
    kind: "step",
    n: 1,
    title: "Find a skill",
    lead:
      "Open the Catalog from the left sidebar to browse everything you have access to. Search by name or keyword (Ctrl+K jumps to the search box), or narrow the list with the filters.",
    points: [
      "Filter by category, tool/harness, or hosted-vs-pointer.",
      "Toggle between the card grid and a compact list — whichever you prefer.",
      "Skills that are new to you since your last visit are flagged with a “new” badge.",
    ],
    image: "/quickstart/find.png",
    alt: "The skilly catalog showing skill cards with search and filters",
  },
  {
    kind: "step",
    n: 2,
    title: "Open a skill",
    lead:
      "Click a skill to see its details: what it does, its full SKILL.md instructions, every published version, and its rating. Use “Show more” to read the complete SKILL.md inline.",
    points: [
      "Versions are immutable — a fix always ships as a new version.",
      "“Latest” is the highest stable version; you can also pin a specific one.",
      "Created and last-updated dates tell you how fresh the skill is.",
    ],
    image: "/quickstart/skill-detail.png",
    alt: "A skill detail page showing the SKILL.md, versions, and install box",
  },
  {
    kind: "step",
    n: 3,
    title: "Install it into your agent",
    lead:
      "On the skill's page, use the Install box to mint your personal install command (you choose how long it stays valid). Copy it and run it in your terminal — skilly serves the skill straight to your agent.",
    code: 'npx skills add "<paste your minted install command>"',
    points: [
      "Leave the version off to always pull the newest stable release on each re-clone.",
      "Add #v1.2.0 to pin a specific version that never moves.",
      "The command carries your own access token — don't share it.",
    ],
    image: "/quickstart/skill-detail.png",
    alt: "The install box on a skill page where you mint an install command",
  },
  {
    kind: "step",
    n: 4,
    title: "Two more ways to connect your agent",
    lead:
      "Installing skills one at a time isn't the only route. If you use Claude Code, add a whole slice of the catalog as a plugin marketplace with a single command — there's one public marketplace, plus one for each team you belong to. The Marketplaces page lists every marketplace you can add and gives you the add command three ways (Terminal, Claude CLI, or a Settings file entry); the key in it is personal, and everything you've added is listed under My marketplaces in the account menu.",
    points: [
      "What you add is a group, not a single skill: a marketplace publishes one plugin per category — productivity, docs, and a general plugin for anything uncategorised — so one command brings the whole group at once. A skill from it is then invoked as /<category>:<skill> (on the public marketplace, /<category>:<namespace>-<skill>).",
      "Or connect your agent over MCP: Claude Code, Claude Desktop, VS Code, and Cursor can talk to skilly directly. Step 5 shows how.",
      "Marketplaces need Claude Code; MCP needs an MCP-capable agent. Your administrator decides whether these are enabled for your registry.",
    ],
    internalLinks: [{ label: "Marketplaces →", href: "/catalog/marketplaces" }],
    image: "/quickstart/connect.png",
    alt: "The Marketplaces page listing the marketplaces you can add to Claude Code",
  },
  {
    // §23 Step 5 — how to USE the MCP server, not just that it exists. Static like the rest of the
    // page: no command here, because the command carries this registry's URL and, for some clients,
    // a client ID (§77.9) — the MCP server page hands both out. The example requests each match a
    // tool the server has (§29 "Tool surface"); the tool names are deliberately not printed.
    kind: "step",
    n: 5,
    title: "Work with skilly from your agent",
    lead:
      "Once your agent is connected over MCP, you work with skilly by asking for things in plain words. Connecting takes three moves. Open MCP server from the account menu. Pick your client — Claude Code, Claude Desktop / claude.ai, VS Code or Cursor — and copy the command or configuration shown for it. Then, the first time the agent reaches skilly, a browser window asks you to sign in and approve the connection.",
    points: [
      "Then ask for what you need: “Search skilly for a skill that writes release notes.” “Show me what it does before I install it.” “Install it” — the agent gets the install command and runs it. “Which of my installed skills are out of date?”",
      "You can contribute the same way: “Propose this folder as a new skill”, “Ask the registry for a skill that …”, or have the agent rate or comment on a skill. A proposal still goes to a human reviewer, and whatever the agent creates is marked as coming from an agent.",
      "The agent works with exactly your permissions. It sees only the skills you can see, and it cannot approve proposals, administer the platform, or delete anything.",
      "No password or token goes into any config file. Only clients your administrators approved can connect; some need a client ID, which the MCP server page puts in the snippet and which is not a secret. Revoke a connection any time on the same page.",
    ],
    internalLinks: [{ label: "MCP server →", href: "/mcp-server" }],
    image: "/quickstart/mcp.png",
    alt: "The MCP server page showing how to connect Claude Code, Claude Desktop, VS Code and Cursor",
  },
  {
    kind: "step",
    n: 6,
    title: "Manage what you've installed",
    lead:
      "My skills in the account menu opens Installed skills — everything you've added, newest first. From here you can re-copy a command, uninstall a skill, or reactivate one you removed.",
    image: "/quickstart/installed.png",
    alt: "The Installed skills page listing the user's installed skills",
  },
  {
    kind: "step",
    n: 7,
    title: "Stay in the loop",
    lead:
      "skilly tells you when something you care about changes. The bell shows notifications — for example when a new version of a skill you maintain or installed ships — and What's new lists every product change, newest first.",
    image: "/quickstart/notifications.png",
    alt: "The notifications page in skilly",
  },
  {
    // §23 / §31.5 — the exploration nudge, deliberately unnumbered so the consumer spine stays 1–7,
    // and deliberately placed here: the reader has now met every part of skilly a badge refers to.
    // The Quick start badge is named tenselessly ("Completing this Quick start earns…") so the line
    // stays true for someone reopening the page months later. Habits badges (Night Shift, Weekend
    // Warrior) are deliberately NOT named here — see the spec. Names quoted below are guarded by
    // content.test.ts against the shared catalog, so a rename fails the build.
    kind: "achievements",
    title: "Collect the badges as you go",
    lead:
      "skilly quietly keeps track of which parts of it you have actually tried, and turns each first time into a badge. Completing this Quick start earns one of them: Read the Manual. Everything else starts locked, and every locked badge on your profile spells out how to earn it — so the list doubles as a map of what there is to try.",
    points: [
      "The badges follow the steps you have just read: Hello, Skill for your first install, Bulk Buyer for your first marketplace, Ghost in the Machine once an agent talks to skilly over MCP, Wishful Thinker for asking the org for a skill nobody has built yet, and Homegrown for proposing one of your own.",
      "Your earned badges form a hall that any signed-in colleague can open. There is a switch on your Profile if you would rather keep it to yourself.",
      "These are personal and permanent — once earned, never lost. The small badges under people's avatars are a different thing: those are the competitive leaderboard ones, and they change hands as the board moves.",
    ],
    internalLinks: [{ label: "My achievements →", href: "/profile#achievements" }],
    image: "/quickstart/achievements.png",
    alt: "The Achievements card on the profile page, showing earned badges alongside locked ones with hints on how to earn them",
  },
  {
    kind: "contribute",
    title: "Want to contribute a skill?",
    lead:
      "Anyone can propose a skill. Use Propose skills in the sidebar to upload a bundle or point at a git repo; a reviewer checks it (it's scanned automatically) and, once accepted, it's published to the catalog for everyone with access. The full lifecycle is in the User Manual.",
    image: "/quickstart/propose.png",
    alt: "The propose-a-skill form",
  },
  {
    kind: "closing",
    title: "That's the essentials",
    lead:
      "You're ready to go. Head to the catalog to find your first skill — and remember you can reopen this Quick start any time from the account menu. For the complete guide (contributing, reviewing, administration), ask your administrator for the skilly User Manual.",
  },
];
