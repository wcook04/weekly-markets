# Weekly Markets

**[Open the site](https://wcook04.github.io/weekly-markets/)**

[![The site's first page](https://wcook04.github.io/weekly-markets/share.png)](https://wcook04.github.io/weekly-markets/)

A report on the world's markets and economies, charts on each topic, and the figures behind them. The figures come from 34 publishers, such as the US Treasury, the Federal Reserve, the European Central Bank and the US Securities and Exchange Commission. This edition is dated 23 December 2026.

Press “?” beside a chart to read what it shows, which files and programs it was made from, its data and its code. [How it works](https://wcook04.github.io/weekly-markets/#/how) follows one number from the publisher's file to the page.

Will Cook chose the subjects, the publishers and the rules for what comes first. He built the site with two AI coding tools, Claude Code and Codex. Programs calculate every figure. An AI model, Claude Opus 5.6, writes the sentences of the report from the figures that the programs have calculated.

## Use the data

Two files hold 694 series with 919,432 dated values, from 1 January 1947 to 23 December 2026.

| File | One row for each |
| --- | --- |
| [`series.csv`](https://wcook04.github.io/weekly-markets/edition/tables/series.csv) | series: what it measures, its unit, how often it comes, its publisher and its terms of use |
| [`readings.parquet`](https://wcook04.github.io/weekly-markets/edition/tables/readings.parquet) | dated value: the series, the date and the value |

These lines load the second file and print yearly averages of the US Treasury 10-year yield (%), Brent crude oil, spot (US$ a barrel) and EUR/USD (US dollars per EUR). The latest year is averaged up to the date of this edition.

```python
import pandas as pd

readings = pd.read_parquet('https://wcook04.github.io/weekly-markets/edition/tables/readings.parquet')
three = readings[readings.series.isin(['curve-us-par-10y', 'eia-brent', 'eurusd'])]
table = three.pivot(index='date', columns='series', values='value')
table.groupby(lambda day: day.year).mean().round(2).tail(10)[::-1]
```

```sql
-- the same in DuckDB
PIVOT (
  SELECT year(date) AS year, series, value
  FROM read_parquet('https://wcook04.github.io/weekly-markets/edition/tables/readings.parquet')
  WHERE series IN ('curve-us-par-10y', 'eia-brent', 'eurusd')
)
ON series USING round(avg(value), 2)
ORDER BY year DESC LIMIT 10
```

Both files are replaced with each new edition. The answer is printed on [Use the data](https://wcook04.github.io/weekly-markets/#/how/use).

The figures belong to their publishers. The last columns of `series.csv` have the credit that each publisher asks for and the address of its terms.

## What is in this repository

| Name | Contents |
| --- | --- |
| `index.html`, `assets/` | The built pages, their styles and their code. The code behind each chart is in `assets/code/`. |
| `edition/` | The figures of this edition, one JSON file for each page, chart or market, and the two files above. |
| `2026-12-13/` | An earlier issue, kept at its old address. |
| `THIRD_PARTY_NOTICES.txt` | The licences of the fonts and code libraries. |

The programs that collect the figures are in another repository, which isn't public. Some publishers don't allow their figures to be republished. The site names those markets and leaves out their values.

If you find a mistake, [open an issue](https://github.com/wcook04/weekly-markets/issues/new) with the address of the page and what you expected to see.

Nothing here is investment advice.
