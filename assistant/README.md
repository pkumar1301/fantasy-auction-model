# GM assistant (Project 2)

A Claude agent on top of the Project 1 auction model. The manager asks in plain English; the agent answers by
calling tools that run the board's own valuation code, so every price, max bid and roto-point figure matches
the auction board (`docs/index.html`).

The web version (the draft room, all five league formats) is described in the [root README](../README.md#project-2-gm-assistant-draft-room)
and below. The Python version, usable with an API key (`agent.py`) or a Claude subscription (`mcp_server.py`):

* **What-if chat** (Elliot's use case 1): "I have $40 left, I'm weak in threes and only have a PF spot open.
  Who should I target?", "What if I punt FT%?", "Anunoby is at $30, keep bidding?"
* **News agent** (Elliot's use case 2): "I'm thinking of bidding on Haliburton. Any news?" It checks the
  official injury reports and news feeds (plus a search API, if a key is set), then re-values the player:
  injury text → injury type → games missed (stated timeline, or the historical median for that injury from
  Project 1) → new value, max bid and roto gain, before vs after.

## Setup

```bash
python3 -m venv .venv && . .venv/bin/activate
python3 -m pip install -r assistant/requirements.txt   # the assistant only needs these 4 packages;
                                                # requirements.txt (torch etc.) is only for rebuilding Project 1
cp assistant/.env.example .env        # then add your ANTHROPIC_API_KEY (and optionally a search key)
```

## Use

```bash
python3 -m assistant.cli                                    # chat in the terminal
python3 -m assistant.cli --state auction-state.json         # start from the board's Export file
python3 -m assistant.cli --ask "Who's the best center for me under $20?"
python3 -m assistant.cli --tool find_targets --args '{"position":"PF","need_categories":["3PM"],"budget_left":40,"open_spots":1}'
```

`--tool` calls one tool directly with no LLM and no key, which is handy for checking numbers. In chat,
`/save file.json` writes the auction state, which the board can import.

## Use it with a Claude subscription (no API key)

`assistant/mcp_server.py` serves the same 15 tools over MCP (standard library only). Claude does the
reasoning and the server supplies every number. The auction state is kept in `auction-state.json`
(gitignored), so recorded sales survive restarts.

**Claude Code** (in the repo folder, with the venv active so `python3` has pandas):

```bash
claude                                   # approve the "fantasy-gm" server from .mcp.json when asked
# for exactly the assistant's behaviour (its rules, no coding tools):
python3 -m assistant.mcp_server --print-rules > /tmp/gm_rules.txt
claude --system-prompt-file /tmp/gm_rules.txt --tools "" --allowedTools mcp__fantasy-gm
```

**Claude desktop app:** Settings → Developer → Edit Config, then add (with your absolute paths):

```json
{
  "mcpServers": {
    "fantasy-gm": {
      "command": "/ABSOLUTE/PATH/fantasy-auction-model/.venv/bin/python",
      "args": ["-m", "assistant.mcp_server", "--state-file", "/ABSOLUTE/PATH/fantasy-auction-model/auction-state.json"],
      "env": {"PYTHONPATH": "/ABSOLUTE/PATH/fantasy-auction-model"}
    }
  }
}
```

Restart the app. The server sends its rules as MCP instructions. For the closest match to the tested
behaviour, also paste the output of `python3 -m assistant.mcp_server --print-rules` into a Claude Project's
instructions and chat inside that Project.

**Evaluate on the subscription** (needs the `claude` CLI, signed in):

```bash
python3 -m assistant.eval.run_eval --backend claude-code --model sonnet --skip-live      # 24 questions
python3 -m assistant.eval.run_conversations --backend claude-code --model sonnet --runs 3 # Part D scripts
```

Results so far: `assistant/eval/RESULTS.md`.

## Deploy on Vercel (a link for the team, runs on MIT Parley)

The web version is a static page plus two serverless functions (`api/chat.js`, `api/health.js`). The
functions run the same tools in JavaScript (`assistant/web/gm_core.js`, parity-tested against the Python)
plus live news (`assistant/web/news_live.js`), and call Claude through Parley with your key. Vercel's free
plan allows 5 minutes per request. Netlify's free plan stops at 10 seconds, which is too short for an
answer that needs several tool calls.

1. Sign up at vercel.com with GitHub. Choose **Add New → Project** and import `pkumar1301/fantasy-auction-model`.
   Leave the framework as **Other**: `vercel.json` already sets the build (`node assistant/web/build_site.js`).
2. Add the **Environment Variables** before the first deploy:

   | Name | Value |
   |---|---|
   | `ANTHROPIC_BASE_URL` | `https://parley.api.mit.edu` |
   | `ANTHROPIC_API_KEY` | your Parley key (parley.mit.edu → Parley API) |
   | `APP_PASSWORD` | any password you share with the team (strongly recommended: the key is yours) |
   | `ANTHROPIC_MODEL` | optional, defaults to `claude-sonnet-5` on Parley |
   | `TAVILY_API_KEY` / `BRAVE_API_KEY` / `EXA_API_KEY` | optional, for `search_news` |

3. **Usage limits** (recommended without a password): in the Vercel project, **Storage → Create Database →
   Upstash for Redis** (free), connected to this project. That adds `UPSTASH_REDIS_REST_URL` and
   `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`); redeploy. Limits default to 20
   questions per visitor per hour and 200 a day for the whole site; change them with `RATE_LIMIT_PER_HOUR`
   and `DAILY_LIMIT` (0 turns a limit off). Visitors are counted by a salted hash of their IP address, never the
   address itself. Without Redis the limits still apply, but each server copy counts separately.
4. **Deploy**, then open `https://<your-project>.vercel.app/api/health?password=<APP_PASSWORD>`. You want
   `"ok": true` and `"tool_use_works": true`. If not, the `problem` field says what to fix (key, model name).
5. Share `https://<your-project>.vercel.app` (and the password, if you set one). Each push to `main` redeploys.
   `/api/health` also shows the limits and today's question count.

What the web version adds over the published Claude page: live news (`rss_news`, `search_news`,
`roster_news`), voice (mic button and "read answers aloud", using the browser's built-in speech
recognition; it works best in Chrome and Edge), and no Claude account needed for visitors. Each visitor's
draft is kept in their browser and sent with each question; the server keeps nothing.

**Run it locally:** `node assistant/web/build_site.js && node assistant/web/dev_server.js`, then open
http://localhost:3000. It reads the same `.env`. **Tests:** `node assistant/web/test_server.js` (server
code, offline), `node assistant/web/test_formats.js` (the five leagues, head-to-head tools, board state round
trips), `node assistant/web/board_parity_test.js` (roto tools = the boards) and
`python3 -m assistant.web.parity_test` (JS tools = Python tools).

## The draft room: all five boards with the assistant

The site's home page is the draft room. The team's original auction boards (`docs/`) run unchanged in a frame on
the left: nomination panel with live value, max bid, verdict and price ladder; the record-sale form; the KPI strip;
the available players, teams and budgets, projected standings, sales log and category tabs; export, import and
reset. The assistant sits on the right. A picker at the top switches the league:

| League | Board | Assistant tools |
|---|---|---|
| Roto, 14 teams | `docs/index.html` | `gm_core.js` (parity-tested against the Python and the board) |
| Roto, 12 teams with positions | `docs/roto12.html` | `gm_core.js` with lineup slots and the $1 minimum (8930/8930 values match the board) |
| Head-to-head, 12 teams | `docs/h2h.html` | `h2h_tools.js` on the board's own engine |
| Head-to-head, 14 teams | `docs/h2h14.html` | same |
| Head-to-head, 12 teams, league 2 | `docs/h2h_league2.html` | same |

The board and the assistant share one saved draft per league (the board's own browser storage key), so a sale
recorded on the board is what the assistant sees, and a sale, punt or target change made in the chat appears on
the board straight away (it reloads, keeping its tab and sort). **Sample draft** records two rounds at start
prices so standings, playoff odds and trades have something to work with; export from the board first to keep a
real draft.

**Head-to-head tools** (`assistant/web/h2h_tools.js`). `board_engine.js` runs each board's own valuation code
in a Node sandbox, so every number is the board's: live price, my max, edge, my gain (expected net category
wins in my target categories per season, playoff weeks weighted), weekly win chance by category, playoff odds
(the board's simulation, seeded so the same draft gives the same answer). Tools: `team_summary`,
`find_targets` (by edge, as the board sorts; optional position, price cap, hypothetical targets),
`player_card` (with a price ladder), `bid_check` (the board's verdict rule), `compare_players`,
`punt_scenario`, `list_builds` (the pre-tested builds), `standings`, `find_trades` / `evaluate_trade` (my side
judged in my target categories, theirs in all 9; budgets unchanged), `record_sale` / `undo_sale`,
`set_category_targets`, `set_playoff_weight`, `injury_history`, `news_impact`, plus the live news tools.
In head-to-head, trades where both sides gain are rare while I target all 9 categories; punting is what opens
them.

The earlier stand-alone assistant page (14-team roto, with its own ledger) is still at `/assistant.html`.

## Trades and roster news

* `find_trades` searches 1-for-1 (optionally 2-for-1) trades between my team and every other team, keeping
  only those where **both** teams gain projected roto points, ranked by the smaller side's gain.
  `evaluate_trade` judges one specific offer or counteroffer. Claude writes the pitch from the other side's
  point of view, using only the category gains the tool returns. Positions aren't checked.
* `roster_news` is the alert check, run on demand: the newest headline for each player on my roster, and for
  each one that mentions an injury or timeline, games missed, value before/after and the change in my team's
  projected roto points. Push alerts (Telegram) wait on the Scout Board code.

## Browser version (share a link, no install, no API key)

`assistant/web/` is the same assistant as a published Claude page. The tools run in the visitor's
browser (`gm_core.js`, a JavaScript port of the engine, the what-if tools and the offline news tools), and
Claude does the reasoning through the page's own access to Claude, so **each question uses the visitor's own
Claude usage**. Visitors must be signed in to Claude, and Claude asks them once to allow it.

* **What it can do:** all what-if tools, `injury_history` (precomputed for the 190 board players with
  history), and `news_impact` on news text the visitor pastes in.
* **What it can't do:** live news. A published page can't reach other websites, so `rss_news`,
  `latest_injury_report` and `search_news` aren't there.
* **Where state lives:** recorded sales stay in that visitor's browser.

```bash
python3 -m assistant.web.build_data     # gm_data.json: board, injury tables, injury histories (about 1 min)
python3 -m assistant.web.parity_test    # JS tools = Python tools: 177 cases, 203 tool calls, every field
python3 -m assistant.web.build_page     # dist/index.html + dist/gm_data.json, ready to publish
```

Re-run all three after changing the engine, the tools or the data, so the page never drifts from the
Python. Published at https://claude.ai/artifact/WFdpfcj1UwrHqXnNSYt88j (private until shared).

## How it works

```
manager question
   └─ agent.py: Claude tool-use loop (system prompt: every number must come from a tool)
        ├─ tools/whatif.py   team_summary, find_targets, player_card, bid_check, compare_players,
        │                    punt_scenario, standings, record_sale, undo_sale, set_category_weights
        ├─ tools/news.py     injury_history, latest_injury_report, rss_news, search_news, news_impact
        └─ engine.py         Python port of the board's valuation (live price, max bid, roto points)
```

* `engine.py` mirrors the `valuation` block of `docs/index.html` line for line.
  `tests/test_engine_parity.py` runs the board's JavaScript in Node and checks that live prices, start
  prices, max bids, roto gains and all 14 teams' points match (180/180 values, across 3 scenarios).
* Hypotheticals ("if I had $60 and 3 spots") run on a copy of the board and never change the real state.
* `news_impact` uses the same injury keyword rules as `src/injury_types.py` (read from that file, so they
  stay in sync) and the games-missed table `results/injury_absence_by_type.csv`. A minutes change
  (trade, new role) scales the player's per-game line and recomputes his z-scores the way
  `src/build_values.py` does.
* Each turn is logged to `logs/assistant_*.jsonl`: question, tool calls and outputs, answer, tokens, time.

## Tests and evaluation

```bash
python3 -m assistant.tests.test_engine_parity   # Python engine = board JavaScript (needs node)
python3 -m assistant.tests.test_agent_loop      # agent loop with a fake Claude client (offline)
python3 -m assistant.tests.test_mcp_server      # MCP server over stdio, state file persistence (offline)
python3 -m assistant.tests.test_eval_harness    # Claude Code stream parsing + conversation checks (offline)
python3 -m assistant.eval.run_eval --skip-live  # 24 questions scored against the engine (needs API key)
```

`eval/questions.jsonl` has 20 what-if and 5 news questions, all starting from the same mid-auction state
(14 sales; my team holds Maxey $62 and Murray $48). The scorer checks the right tool was called, the engine's
top pick is named, and every $ figure and player name in the answer appears in that turn's tool results. It
also includes one made-up player to check that the agent says he isn't on the board.

## Limits (state these in the write-up)

* The web app supports all five boards. The Python version (CLI, MCP server, evaluation) covers the 14-team
  roto board only.
* The evaluation runs one league state with one run per question, and the questions were written by the
  team, not by real managers.
* Games-missed estimates are historical medians when no timeline is reported. The 90th percentile is shown
  because injuries have long tails.
* Free feeds cover headlines, not every beat report. The search API fills gaps but needs a key, and results
  depend on the provider.
* Max bid is found by the board's 9-step search, so it can land $1 below the true break-even price.
  Kept as-is so the chat matches the board.
* Live sources were checked by a separate test agent (Muse) on 2026-11-25: the official injury-report PDF
  parsed correctly (5/5 rows checked by hand), and the feeds were reachable. Free feeds alone had thin
  coverage of star players, so `rss_news` now also runs a per-player Google News search and reports items
  scanned per feed. The Google News feed and the search APIs haven't yet been checked against the live sites.
