# Lines of code: GitHub tracker

A dashboard of how many lines of code **you** wrote on GitHub. Paste your profile
URL and it scans every repo you can access, then:

- counts only commits authored by your account (merge commits skipped, duplicates counted once)
- subtracts lockfiles, build output, minified and generated files
- separates **AI-assisted** commits (Claude, Copilot, Cursor, Codex, Gemini, Aider…) so they don't count as yours
- lets you untick any repo you don't want counted
- includes private repos, using a read-only token kept on the server
- caches results in your browser, so later visits only fetch new commits

Built with Next.js, with no other dependencies. Deploys to Vercel's free tier.

---

## Quick start

```bash
unzip github-loc-tracker.zip
cd github-loc-tracker
chmod +x setup.sh
./setup.sh
```

The script checks Node (20.9+), installs dependencies, asks for your token,
writes `.env.local`, runs the offline tests, then asks whether to **run locally**,
**deploy to Vercel**, or both.

| Command | What it does |
|---|---|
| `./setup.sh` | Full interactive setup |
| `./setup.sh local` | Start at http://localhost:3000 |
| `./setup.sh deploy` | Deploy to Vercel and set the env vars there |
| `./setup.sh all` | Deploy, then run locally |
| `./setup.sh config` | Only rewrite `.env.local` |

On Windows, run it in **WSL** or **Git Bash**.

---

## Create the token (how private repos work)

GitHub's API only shows private repos to a token that has access to them. The
token lives in an environment variable on the server and is never sent to the
browser. The browser only receives line counts.

**Fine-grained token (recommended, read-only):**

1. Open https://github.com/settings/personal-access-tokens/new
2. **Resource owner:** your account
3. **Repository access:** *All repositories* (or pick the ones to count)
4. **Permissions → Repositories → Contents: Read-only** (Metadata is added automatically)
5. Generate the token and paste it into `./setup.sh`

**Repos owned by an organisation:** a fine-grained token covers one owner, so
either create a second token with that org as resource owner (the org may need to
approve it), or use a **classic token** with the `repo` scope instead
(https://github.com/settings/tokens/new). A classic `repo` token can also *write*;
the app never writes, but a read-only token is safer if it ever leaks.

Without a token nothing works: GitHub's GraphQL API needs one even for public repos.

---

## Deploy to Vercel

`./setup.sh deploy` does it all: login, link, env vars, production deploy.

To do it by hand instead:

1. Push this folder to a GitHub repo (`.env.local` is git-ignored).
2. In Vercel, choose **Add New → Project** and import the repo. The framework is detected as Next.js.
3. Under **Settings → Environment Variables**, add the variables below, then redeploy.

| Variable | Required | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | yes | The token above |
| `DASHBOARD_PASSWORD` | recommended | Without it, anyone with your URL can see your private repo names and counts. Each browser asks for it once. |
| `DEFAULT_GITHUB_USER` | no | Profile loaded when the page opens |
| `EXCLUDED_REPOS` | no | Comma-separated repos to leave out by default, e.g. `dotfiles,old-*,me/scratch` |

The API routes stop after about 40 seconds and hand the browser a cursor to continue
from, so huge repos also work within Vercel's free-tier function limits.

---

## How lines are counted

For each repo, on its **default branch**:

1. Fetch commits whose author is **linked to your GitHub account** (GraphQL `history(author:)`).
2. Skip **merge commits**, whose diff is other people's work or work already counted.
3. For commits with **100+ changed lines**, fetch the per-file breakdown and subtract
   files matching `counting.excludedFiles` (lockfiles, `dist/`, `*.min.js`, snapshots…).
   Smaller commits are counted as GitHub reports them. Set `inspectFilesAbove: 0`
   to inspect every commit, which costs more API calls.
4. Flag AI-assisted commits (next section).
5. Count each commit once, even if it was pushed to several repos.

**Lines added** is the default. Switch to **Net (added − deleted)** on the dashboard.

### Missing commits?

- Commits made with an email that isn't on your GitHub account can't be matched.
  Add every email you commit with at **GitHub → Settings → Emails**.
- Work only on unmerged branches isn't counted. Squash-merged PRs are counted.
- **By language** credits each repo's lines to the repo's main language. It's an
  approximation, not a per-file split.

---

## AI-assisted commits

A commit is flagged when any of these is true:

- A `Co-authored-by:` trailer names an AI tool, e.g. `Claude <noreply@anthropic.com>`,
  Copilot, `Cursor Agent <cursoragent@cursor.com>`, Codex, Gemini, Devin…
- The message contains a marker such as `🤖 Generated with [Claude Code]`,
  `Claude-Session:` or `aider: `, or your own `[ai]` tag.
- The author name was rewritten by the tool, e.g. `Your Name (aider)`.
- A `[bot]` co-author is present (dependabot, github-actions…).

The toggle **Leave out AI-assisted commits** is on by default. Those lines still
appear in the orange part of the split bar and in **AI-assisted, by tool**.

**Limit:** only commits that *say* they were AI-assisted can be caught. Code an
assistant wrote that you committed under your own name, with no trailer, looks
exactly like code you typed. To tag commits by hand, add `[ai]` to the message.

Patterns are deliberately narrow, so a human co-author named "Claude Dupont" or
"Devin Smith" isn't flagged. Edit them in `tracker.config.js → ai.tools`.

---

## Leaving repos out

Three ways:

1. **On the dashboard:** untick repos in the *Repos* table, or use *Untrack all*.
   This is saved in your browser.
2. **`EXCLUDED_REPOS`** env var: the default for every browser.
3. **`tracker.config.js → repos.exclude`**: the same, kept in code.

Forks are left out unless you turn on **Include forks**. **Only mine** limits the
scan to repos you own; **All I can access** adds org and collaborator repos.

---

## Customising

Everything lives in **`tracker.config.js`**: excluded file patterns, the inspection
threshold, AI patterns and default toggles. Redeploy after editing. Browser caches
reset themselves when counting rules change.

```
app/
  page.js, layout.js, globals.css
  api/meta/route.js       setup info for the page (no GitHub data)
  api/repos/route.js      list repos the token can see
  api/commits/route.js    commits for one repo, paged by time budget
components/
  Dashboard.js            the page
  charts.js               line chart, bar list, split bar (plain SVG/HTML)
lib/
  github.js               GitHub GraphQL + REST client (server only)
  ai.js                   AI-commit detection
  files.js                glob matching for excluded files and repos
  aggregate.js            totals, per repo/language/month (pure, tested)
  store.js                browser cache
tests/                    `npm test`, offline with a fake GitHub
tracker.config.js         your rules
setup.sh                  install / configure / run / deploy
```

---

## Troubleshooting

| Message | Fix |
|---|---|
| *GITHUB_TOKEN isn't set* | Run `./setup.sh`, or add it in Vercel and redeploy |
| *GitHub rejected the token (401)* | The token expired or was mistyped; make a new one |
| *Can't read owner/repo* | The token doesn't cover that repo (org repo with a personal fine-grained token): see the token section |
| *GitHub rate limit reached* | 5,000 points/hour. Wait for the reset; scanned repos stay cached |
| A repo shows **Failed** | Press **Retry failed**. Very large commits can time out on GitHub's side |
| Numbers look too high | Check **Biggest commits** for vendored code or data files, then add a pattern to `excludedFiles` or untick the repo |
| Wrong numbers after changing settings | **Clear cache & rescan everything** at the bottom of the page |

## Privacy

- The token never leaves the server. API responses contain only short commit SHAs, dates, line counts and AI tool names.
- Commit counts are cached in your browser's localStorage. The dashboard password is stored there too, once you've entered it.
- Search engines are asked not to index the page (`robots: noindex`).
