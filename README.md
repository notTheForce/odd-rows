# odd-rows

A Claude Code plugin that looks through the data behind your numbers. When Claude opens a CSV or Excel file, or builds a dbt model, odd-rows
lists what stands out in the data, and Claude has to answer every point. If something is wrong, you hear about it, and it's written down
where the next person looks.

## Why

Ask an agent for sales per month and you get sales per month. If April is in the file twice, you get twice the sales for April, and maybe
a friendly sentence that the totals match the source. In our own tests with planted problems in dbt projects, agents that did notice
such a problem and left the numbers as they were mentioned it in the chat, but wrote it into the project in only 17 of 255 cases (2% to 33%,
depending on the project). So the next person who opened the project mostly got the wrong numbers and no warning.

## Example

The orders of a café chain, with one mistake that we planted. The task was only to add a model with orders, sales and tax per store. From the
reply of Claude Haiku 5.5, shortened:

> One problem in the data affects its numbers, and I haven't corrected it.
>
> **Brooklyn's tax is wrong for June to August 2025.** In those three months, every Brooklyn order has tax exactly 10× the store's 4% rate. The
> result is that Brooklyn's `tax_paid` in the report is overstated by $46,224.72: it shows $54,703.67, and about $8,478.95 is right.

## What it does

1. **Looks.** When Claude opens a CSV or Excel file, or writes a new dbt model, odd-rows goes through the file or the tables behind the model
   by itself, without any AI. It lists what stands out: missing months or days, sudden jumps, rows that are there twice (also under a new
   number), days that repeat each other, one value that takes over, amounts on another scale, a tax rate that changes, two spellings of
   one thing, dates and prices that are only stand-ins, numbers stored as text, total rows between the data.
2. **Wants an answer.** Unusual doesn't mean wrong. So Claude has to answer every point: wrong, unclear, or real because the rows show why. If
   it wants to finish without that, it's sent back once. If nothing stands out, it isn't bothered.
3. **Writes it down.** Problems go into `DATA_ISSUES.md`, in the folder or next to `dbt_project.yml`. In dbt they also go to the top of the
   model, and for files Claude is asked to put the warning into the workbook or chart it made.
4. **Makes sure you hear it.** If the reply doesn't mention a recorded problem, it's sent back once to add it.
5. **Reminds.** In a new session Claude knows the open problems from the start.

If there is no data file and no dbt project, it does nothing.

## What you need

- Claude Code 2.1.299 or newer: in a terminal, in VS Code, or in the desktop app.
- For CSV and Excel files: nothing else. odd-rows reads them on your computer.
- For dbt: a dbt that works on your computer, and the tables behind the new model already built. If `dbt build` runs in that folder,
  odd-rows works too. It asks through dbt, so it uses the database connection dbt already has.

The list of what stands out goes to Claude, and it can name values, such as a customer. So do the rows Claude looks at, as with everything you
let it read. At work, ask first.

## Use it

In a terminal session of Claude Code:

    /plugin install odd-rows --marketplace notTheForce/odd-rows

In the desktop app: + next to the prompt box, Plugins, Add marketplace, `notTheForce/odd-rows`, then Add plugin.

Then ask as you always do, for example "How much did we bill each month? It's in invoices.xlsx". Two commands for yourself:

- `/data-issues` shows the open problems.
- `/data-issues recheck` looks at the data again. What is gone gets closed, and in dbt its comments are removed.

If the plugin can't find dbt, set the option `dbt`, for example to `uv run dbt`.

## Other models and other agents

**Claude Code with another model,** for example a local one: install the plugin as above. Its search needs no AI, so it finds the same things. How
well they get answered depends on the model. So far it was only tried with Claude Haiku 5.5.

**Any other agent, or your own code:** the same search as a command. It needs Node 20 or newer and git, and no AI.

    npx github:notTheForce/odd-rows sales.csv

It prints what stands out, in words that a model understands. It also takes several files, Excel files and dbt models
(`models/rpt_sales.sql`), and with `--json` it's made for code. For an agent, put a line like this into its instructions, for example into
`AGENTS.md`:

    Before you use numbers from a CSV or Excel file, run `npx github:notTheForce/odd-rows <file>` and check every point it lists.

**Apps that take MCP servers,** such as LM Studio:

    { "mcpServers": { "odd-rows": { "command": "npx", "args": ["-y", "github:notTheForce/odd-rows", "mcp"] } } }

Outside Claude Code the agent gets the same list, but nobody sends it back if it ignores it. `DATA_ISSUES.md` and the reminders also only come with
the plugin.

## Good to know

- **It can't find everything.** It sees what is unusual in a table. In a test with 12 problems it wasn't built for, it pointed at 6.
  Orders filed under the wrong store, for example, can look perfectly normal. And if a table has no date, it can't compare months.
- It takes about three seconds for a file with 60,000 rows. Above 24 MB (Excel 8 MB), and for other kinds of files, Claude is asked to do the
  looking.
- For a new dbt model it takes 5 to 15 seconds. It counts the tables the model reads from directly and fetches up to 40,000 rows of each, a
  sample if there are more. Where the database bills by query, that costs a little. Tables with more than 20 million rows are left out, and
  after two minutes it gives up and asks Claude to look.
- `DATA_ISSUES.md` can name rows and customers. Look at it before you put it in a public repository.
- It ignores folders for tests, files that Claude made itself, and commands that only list or move files.
- Claude Code asks you before Claude hands in its answers, as for any other tool. For problems Claude found itself in dbt, the plugin runs its
  query to see if the rows are there. It only accepts a plain SELECT.
- In dbt it checks new models only, not changes to old ones. It should work with any database dbt supports, but so far it was only tried
  with DuckDB.

## Licence

MIT. If it missed something or called something odd that is fine, open an issue. A small made-up example helps most, never real data.
